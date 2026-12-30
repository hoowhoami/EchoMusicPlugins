/**
 * 自动签到领VIP (daily-vip-signin) v1.3.10
 *
 * 每天按北京时间领取酷狗概念版「每日签到」与「升级奖励」各 1 天 VIP。
 * 只调用宿主封装接口，不保存账号凭证；遇到安全验证（ssaCode / 20028）交由宿主处理。
 * 同一自然日最多自动尝试 4 次：普通失败间隔 5 分钟，风控间隔 30 分钟。
 *
 * 自启、重启或手动重新开启后的首次签到立即执行（启动后等待 3 秒让登录态就绪）；
 * 只有持续挂机跨过北京零点，才按面板中的签到时间加随机延迟触发。两次领取之间
 * 随机等待 3～5 秒。结果与月度摘要写入插件 KV；面板由宿主「更多应用」入口打开，
 * 无独立页面、侧边栏或设置页，也不发送通知。
 */

const RECORD_KEY = "record";
const HISTORY_KEY = "history";
const MONTH_KEY = "monthSummary";
const SETTINGS_KEY = "settings";
export const DAILY_SCHEDULE_DEFAULT = Object.freeze({ time: "00:00", delayMin: 1, delayMax: 30 });
export const DAILY_DELAY_MIN_MINUTES = 1;
export const DAILY_DELAY_MAX_MINUTES = 60;

/* 本机每日执行历史最多保留 31 天，用于补齐月度记录的签到时刻 */
const HISTORY_LIMIT = 31;
const MAX_AUTO_ATTEMPTS = 4;
const NORMAL_RETRY_INTERVAL_MS = 5 * 60 * 1000;
const RISK_RETRY_INTERVAL_MS = 30 * 60 * 1000;
const TICK_MS = 5 * 60 * 1000;
/* 官方要求两次领取至少间隔 2.5 秒；实际在 3～5 秒（含边界）随机等待，避免固定节奏 */
export const CLAIM_UPGRADE_GAP_MIN_MS = 3000;
export const CLAIM_UPGRADE_GAP_MAX_MS = 5000;
export function claimUpgradeDelayMs(random = Math.random) {
  const value = Number(typeof random === "function" ? random() : random);
  const ratio = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  return Math.min(
    CLAIM_UPGRADE_GAP_MAX_MS,
    CLAIM_UPGRADE_GAP_MIN_MS
      + Math.floor(ratio * (CLAIM_UPGRADE_GAP_MAX_MS - CLAIM_UPGRADE_GAP_MIN_MS + 1))
  );
}
const STARTUP_DELAY_MS = 3 * 1000;

/* 视为「今日已领」的业务码：131001 / 130012 为今日已领取，30002 为今日次数已用完
 * （口径来自 LSPosed 模块 KugouAutoSignin 对酷狗概念版 5.2.9 的实测）。 */
const ALREADY_CODES = [131001, 130012, 30002];
const ALREADY_RE = /已(经)?(领取|签到|领过|领取过|完成)|已用光|次数已(用完?|领完?|耗尽)|重复(领取|签到)|今日已/;

/* 需要转为可读提示的业务错误码 */
const CODE_TEXT = {
  20028: "账号风控：请到酷狗概念版 App 查看并处理",
  51002: "登录已失效，请重新登录",
  20018: "登录已失效，请重新登录",
  20010: "登录已失效，请重新登录",
};

/* ---------------- 纯工具函数 ---------------- */

function pad2(n) {
  return String(n).padStart(2, "0");
}

/** 将 Date、时间戳或可解析的日期字符串转为北京时间 YYYY-MM-DD；无效输入回退当前时刻。 */
export function beijingDate(input) {
  let d;
  if (input instanceof Date) d = input;
  else if (input === undefined || input === null || input === "") d = new Date();
  else d = new Date(input);
  if (Number.isNaN(d.getTime())) d = new Date();
  try {
    // en-CA 的日期格式恰好是 YYYY-MM-DD
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(d);
  } catch (err) {
    const t = new Date(d.getTime() + 8 * 3600 * 1000);
    return t.getUTCFullYear() + "-" + pad2(t.getUTCMonth() + 1) + "-" + pad2(t.getUTCDate());
  }
}

/** 北京时间 HH:mm（与系统时区无关） */
export function formatBeijingTime(input) {
  const ms = Number(input);
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const d = new Date(ms + 8 * 60 * 60 * 1000);
  return pad2(d.getUTCHours()) + ":" + pad2(d.getUTCMinutes());
}

/** 指定时刻所属北京时间自然日的 00:00:00 对应的毫秒时间戳 */
export function beijingDayStartMs(input) {
  return Date.parse(beijingDate(input) + "T00:00:00+08:00");
}

function parseDelayMinutes(value) {
  if (typeof value === "number") return Number.isInteger(value) ? value : NaN;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number(value.trim());
  return NaN;
}

function formatMinuteOfDay(totalMinutes) {
  return pad2(Math.floor(totalMinutes / 60)) + ":" + pad2(totalMinutes % 60);
}

/**
 * 校验跨天挂机签到设置并返回规范化对象。
 * 要求：HH:mm 时间；延迟为 1～60 的整数分钟且最小值严格小于最大值；
 * 签到时间加最大延迟不得超过当天 23:59。失败时返回可直接展示的 error。
 */
export function validateDailySchedule(raw) {
  if (!raw || typeof raw !== "object") return { ok: false, error: "签到时间设置无效" };
  const time = String(raw.time || "").trim();
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!match) return { ok: false, error: "请选择有效的签到时间" };
  const delayMin = parseDelayMinutes(raw.delayMin);
  const delayMax = parseDelayMinutes(raw.delayMax);
  if (
    !Number.isInteger(delayMin)
    || !Number.isInteger(delayMax)
    || delayMin < DAILY_DELAY_MIN_MINUTES
    || delayMax > DAILY_DELAY_MAX_MINUTES
  ) {
    return { ok: false, error: "随机延迟请输入 1～60 的整数分钟" };
  }
  if (delayMin >= delayMax) return { ok: false, error: "最小延迟必须小于最大延迟" };
  const baseMinutes = Number(match[1]) * 60 + Number(match[2]);
  if (baseMinutes + delayMax > 1439) return { ok: false, error: "最晚触发时间不能超过当天 23:59" };
  return { ok: true, schedule: { time, delayMin, delayMax } };
}

/** 规范化跨天挂机设置；缺失或非法时回退默认值。 */
export function normalizeDailySchedule(raw) {
  const checked = validateDailySchedule(raw);
  return checked.ok ? checked.schedule : { ...DAILY_SCHEDULE_DEFAULT };
}

/** 把合法设置格式化为实际随机区间的起止时间，例如「00:01～00:30」。 */
export function formatDailyScheduleRange(raw) {
  const checked = validateDailySchedule(raw);
  if (!checked.ok) return "";
  const s = checked.schedule;
  const base = Number(s.time.slice(0, 2)) * 60 + Number(s.time.slice(3, 5));
  const from = formatMinuteOfDay(base + s.delayMin);
  const to = formatMinuteOfDay(base + s.delayMax);
  return from === to ? from : from + "～" + to;
}

/**
 * 为持续挂机的当天挑选随机触发时刻（基准为北京时间）：
 * - 尚未到最早时刻：在 [最早, 最晚] 内随机；
 * - 已在区间内：在 [当前, 最晚] 内随机；
 * - 已过最晚时刻：返回当前时刻，立即执行。
 */
export function pickDailyScheduledTriggerAt(nowInput, rawSchedule, random = Math.random) {
  const raw = nowInput instanceof Date ? nowInput.getTime() : Number(nowInput);
  const now = Number.isFinite(raw) && raw > 0 ? raw : Date.now();
  const schedule = normalizeDailySchedule(rawSchedule);
  const dayStart = beijingDayStartMs(now);
  const baseMinutes = Number(schedule.time.slice(0, 2)) * 60 + Number(schedule.time.slice(3, 5));
  const baseAt = dayStart + baseMinutes * 60 * 1000;
  const earliestAt = baseAt + schedule.delayMin * 60 * 1000;
  const latestAt = baseAt + schedule.delayMax * 60 * 1000;
  if (now >= latestAt) return now;
  const lo = Math.max(now, earliestAt);
  if (latestAt <= lo) return latestAt;
  const value = Number(typeof random === "function" ? random() : random);
  const ratio = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  return Math.min(latestAt, lo + Math.floor(ratio * (latestAt - lo + 1)));
}

function timeText(ms) {
  if (!ms) return "-";
  const d = new Date(ms);
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(d);
  } catch (err) {
    return pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }
}

function createRecord(date) {
  return {
    date: date,
    done: false,
    source: "",
    updatedAt: 0,
    autoAttempts: 0,
    notifiedFail: false,
    claim: null,
    upgrade: null,
  };
}

function normalizeRecord(raw, today) {
  if (!raw || typeof raw !== "object" || raw.date !== today) return createRecord(today);
  return {
    date: today,
    done: raw.done === true,
    source: String(raw.source || ""),
    updatedAt: Number(raw.updatedAt) || 0,
    autoAttempts: Number(raw.autoAttempts) || 0,
    notifiedFail: raw.notifiedFail === true,
    claim: raw.claim && typeof raw.claim === "object" ? raw.claim : null,
    upgrade: raw.upgrade && typeof raw.upgrade === "object" ? raw.upgrade : null,
  };
}

/** 失败后的再次尝试间隔：安全验证或风控（20028）为 30 分钟，其它失败为 5 分钟。 */
export function retryIntervalMs(rec) {
  const steps = [rec && rec.claim, rec && rec.upgrade];
  for (let i = 0; i < steps.length; i += 1) {
    const s = steps[i];
    if (!s || s.state !== "fail") continue;
    if (Number(s.code) === 20028 || /安全验证|账号风控/.test(String(s.msg || ""))) {
      return RISK_RETRY_INTERVAL_MS;
    }
  }
  return NORMAL_RETRY_INTERVAL_MS;
}

function hasLogin(ctx) {
  try {
    const info = ctx.pinia && ctx.pinia.state && ctx.pinia.state.value && ctx.pinia.state.value.user && ctx.pinia.state.value.user.info;
    return !!(info && info.token && info.userid);
  } catch (err) {
    return false;
  }
}

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

/* ---------------- 酷狗返回解析 ---------------- */

function parseBody(res) {
  let b = res;
  if (typeof b === "string") {
    try { b = JSON.parse(b); } catch (err) { b = { errmsg: b }; }
  }
  if (!b || typeof b !== "object") b = {};
  const nested = b.data && typeof b.data === "object" && !Array.isArray(b.data) ? b.data : null;
  const layers = nested ? [b, nested] : [b];
  const read = function (keys) {
    for (let i = 0; i < layers.length; i += 1) {
      const layer = layers[i];
      for (let j = 0; j < keys.length; j += 1) {
        const v = layer[keys[j]];
        if (v !== undefined && v !== null && v !== "") return v;
      }
    }
    return undefined;
  };
  const rawStatus = read(["status", "status_code"]);
  const statusNum = Number(rawStatus);
  const status = rawStatus === undefined || Number.isNaN(statusNum) ? null : statusNum;
  const code = Number(read(["error_code", "errcode", "err_code"])) || 0;
  const msg = String(read(["errmsg", "error_msg", "message", "error", "msg"]) || "").trim();
  const eventId = String(read(["ssaCode", "ssa_code", "eventId", "event_id"]) || "").trim();
  const already = ALREADY_CODES.indexOf(code) >= 0 || ALREADY_RE.test(msg);
  return {
    ok: status === 1,
    already: already,
    status: status,
    code: code,
    msg: msg,
    eventId: eventId,
    keys: Object.keys(b).slice(0, 12),
  };
}

/** 调一次酷狗接口；需要安全验证时交给宿主，验证通过后重试一次 */
async function invokeWithVerify(ctx, fn) {
  let lastParsed = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let res;
    try {
      res = await fn();
    } catch (err) {
      /* 宿主对非 2xx 会抛 Error("API Error: 502")，业务响应体挂在 err.response.body 上（如 error_code=131001） */
      const resp = err && err.response;
      const body = resp && typeof resp === "object" ? (resp.body !== undefined ? resp.body : resp.data) : null;
      if (body && typeof body === "object") {
        return parseBody(body);
      }
      if (typeof body === "string" && body.trim()) {
        return parseBody(body);
      }
      const parsed = parseBody(null);
      parsed.ok = false;
      parsed.already = false;
      parsed.transportError = String((err && err.message) || err || "请求失败");
      return parsed;
    }
    const parsed = parseBody(res);
    const failed = parsed.status !== null && parsed.status !== 1;
    const needVerify = !!parsed.eventId && (parsed.code === 20028 || (failed && !parsed.already));
    if (attempt === 0 && needVerify) {
      let verified;
      try {
        verified = await ctx.kugouVerification.request(parsed.eventId);
      } catch (err) {
        verified = { ok: false, error: String((err && err.message) || err || "验证请求异常") };
      }
      if (verified && verified.ok) {
        lastParsed = parsed;
        continue;
      }
      parsed.ok = false;
      parsed.verifyCanceled = !!(verified && verified.canceled);
      parsed.verifyError = (verified && verified.error) || "需要完成安全验证";
      return parsed;
    }
    return parsed;
  }
  return lastParsed || { ok: false, already: false, status: null, code: 0, msg: "重试后仍无结果", eventId: "" };
}

function toStep(p) {
  let state = "fail";
  if (p.ok) state = "ok";
  else if (p.already) state = "already";

  let msg = "";
  if (state === "ok") msg = p.msg || "";
  else if (state === "already") msg = p.msg || (p.code === 30002 ? "今日次数已用完" : "今日已领取");
  else if (p.verifyCanceled) msg = "安全验证已取消";
  else if (p.verifyError) msg = "安全验证：" + p.verifyError;
  else if (p.transportError) msg = "网络错误：" + p.transportError;
  else if (p.code && CODE_TEXT[p.code]) msg = CODE_TEXT[p.code] + "（错误码 " + p.code + "）";
  else if (p.msg) msg = p.msg + (p.code ? "（错误码 " + p.code + "）" : "");
  else if (p.code) msg = "错误码 " + p.code;
  else if (p.status === null) msg = "接口返回格式未识别";
  else msg = "接口返回失败";

  return {
    state: state,
    ok: state !== "fail",
    status: p.status,
    code: p.code || 0,
    msg: msg,
    at: Date.now(),
  };
}

/**
 * 生成状态面板的单行结果。后台仍分别记录 claim / upgrade 两步以便重试和排查；
 * 升级成功后当天最终权益为概念VIP，面板只展示最终状态或失败原因。
 */
export function describeDailyResult(rec) {
  if (!rec || recordLikeEmpty(rec)) return "未执行";
  if (rec.done) return "已完成（概念VIP）";
  const claim = rec.claim;
  const upgrade = rec.upgrade;
  if (!claim) return "未执行";
  if (claim.state === "ok" || claim.state === "already") {
    if (upgrade && (upgrade.state === "ok" || upgrade.state === "already")) return "已完成（概念VIP）";
    if (upgrade && upgrade.state === "fail") return "升级奖励失败：" + (upgrade.msg || "未知原因");
    if (upgrade && upgrade.state === "off") return "升级奖励未开启";
    if (upgrade && upgrade.state === "skip") return "升级奖励未执行";
    return "已签到，升级奖励未执行";
  }
  if (claim.state === "fail") return "失败：" + (claim.msg || "未知原因");
  if (claim.state === "off") return "未开启";
  return "未执行";
}

function recordLikeEmpty(rec) {
  return !rec.claim && !rec.upgrade && rec.done !== true;
}

const VIP_TYPE_TEXT = { svip: "概念VIP", tvip: "畅听VIP" };

export function summarizeMonth(res) {
  let b = res;
  if (typeof b === "string") {
    try { b = JSON.parse(b); } catch (err) { b = {}; }
  }
  if (!b || typeof b !== "object") return { month: "", items: null, total: 0, days: 0, types: [], byType: [], text: "", error: "" };
  const root = b.data && typeof b.data === "object" && !Array.isArray(b.data) ? b.data : b;
  let arr = null;
  if (Array.isArray(root)) arr = root;
  else if (Array.isArray(b.data)) arr = b.data;
  else {
    const keys = ["list", "info", "records", "record", "days", "sign_list", "vip_list", "list_data"];
    for (let i = 0; i < keys.length; i += 1) {
      if (Array.isArray(root[keys[i]])) { arr = root[keys[i]]; break; }
    }
  }
  const month = typeof root.month === "string" && /^\d{4}-\d{2}$/.test(root.month) ? root.month : beijingDate().slice(0, 7);
  if (arr) {
    /* 原始响应包含历史月份，只保留当前月用于汇总 */
    const items = [];
    const types = [];
    const byType = [];
    for (let i = 0; i < arr.length; i += 1) {
      const it = arr[i] || {};
      const day = String(it.day || it.date || it.receive_day || "").slice(0, 10);
      if (!day || day.slice(0, 7) !== month) continue;
      const rawType = String(it.vip_type || it.type || "");
      const vipType = VIP_TYPE_TEXT[rawType] || rawType || "VIP";
      if (!types.includes(vipType)) types.push(vipType);
      items.push({ day: day, vipType: vipType });
      let bucket = null;
      for (let j = 0; j < byType.length; j += 1) {
        if (byType[j].type === vipType) { bucket = byType[j]; break; }
      }
      if (bucket) bucket.days += 1;
      else byType.push({ type: vipType, days: 1 });
    }
    items.sort(function (a, c) { return String(c.day).localeCompare(String(a.day)); });
    const days = items.length;
    const text = "本月已领取 " + days + " 天" + (types.length ? "（" + types.join("、") + "）" : "");
    return { month: month, items: items, total: arr.length, days: days, types: types, byType: byType, text: text, error: "" };
  }
  const numKeys = ["count", "total", "days", "month_count", "receive_count", "receive_days", "total_days"];
  for (let i = 0; i < numKeys.length; i += 1) {
    const raw = root[numKeys[i]];
    if (raw === undefined || raw === null || raw === "") continue;
    const v = Number(raw);
    if (Number.isFinite(v) && v >= 0) {
      const n = Math.round(v);
      return { month: month, items: null, total: v, days: n, types: [], byType: [], text: "本月已领取 " + n + " 天", error: "" };
    }
  }
  return { month: month, items: null, total: 0, days: 0, types: [], byType: [], text: "", error: "" };
}

/** 把月度统计整理成轻量摘要，写入插件 KV 供面板与 echo-boot-guard 读取。 */
export function buildMonthSummary(info) {
  const src = info && typeof info === "object" ? info : {};
  const items = Array.isArray(src.items) ? src.items : null;
  const total = Number(src.total);
  const rawDays = Number(src.days);
  const days = items
    ? items.length
    : (Number.isFinite(total) && total >= 0
      ? total
      : (Number.isFinite(rawDays) && rawDays >= 0 ? rawDays : 0));
  const error = src.error ? String(src.error) : "";
  const types = [];
  const addType = function (value) {
    const type = String(value || "").trim();
    if (type && !types.includes(type)) types.push(type);
  };
  if (Array.isArray(src.types)) src.types.forEach(addType);
  if (items) items.forEach(function (item) { addType(item && item.vipType); });
  const byType = [];
  const addTypeDays = function (type, count) {
    const name = String(type || "").trim();
    const n = Number(count);
    if (!name || !Number.isFinite(n) || n <= 0) return;
    let bucket = null;
    for (let i = 0; i < byType.length; i += 1) {
      if (byType[i].type === name) { bucket = byType[i]; break; }
    }
    if (bucket) bucket.days += Math.round(n);
    else byType.push({ type: name, days: Math.round(n) });
  };
  if (Array.isArray(src.byType) && src.byType.length) {
    src.byType.forEach(function (row) { addTypeDays(row && row.type, row && row.days); });
  } else if (items) {
    items.forEach(function (item) { addTypeDays(item && item.vipType, 1); });
  }
  return {
    month: typeof src.month === "string" ? src.month : "",
    days: days,
    types: types,
    byType: error ? [] : byType,
    text: error ? "" : ("本月已领取 " + days + " 天" + (types.length ? "（" + types.join("、") + "）" : "")),
    error: error,
    updatedAt: Date.now(),
  };
}

/**
 * 本月完整领取记录：以酷狗月度接口返回的当月 items 为完整集合（与「本月领取」汇总同源），
 * 用本机同日执行历史补充到分钟的北京时间；早期服务器记录只有日期时 time 为空。
 */
export function buildMonthlyRecords(items, localHistory) {
  const serverItems = Array.isArray(items) ? items : [];
  const localItems = Array.isArray(localHistory) ? localHistory : [];
  const timeByDate = {};
  for (let i = 0; i < localItems.length; i += 1) {
    const local = localItems[i] || {};
    const date = String(local.date || "").slice(0, 10);
    const time = formatBeijingTime(local.at);
    if (date && time) timeByDate[date] = time;
  }
  const rows = [];
  for (let i = 0; i < serverItems.length; i += 1) {
    const item = serverItems[i] || {};
    const date = String(item.day || item.date || "").slice(0, 10);
    if (!date) continue;
    rows.push({
      date: date,
      time: timeByDate[date] || "",
      vipType: String(item.vipType || item.vip_type || item.type || "VIP"),
    });
  }
  rows.sort(function (a, b) { return b.date.localeCompare(a.date); });
  return rows;
}

/* ---------------- 插件入口 ---------------- */

export function activate(ctx) {
  const vue = ctx.vue || {};
  const reactive = typeof vue.reactive === "function" ? vue.reactive : function (o) { return o; };

  const state = reactive({
    record: createRecord(beijingDate()),
    history: [],
    month: { loading: false, loaded: false, month: "", items: null, total: 0, days: 0, types: [], byType: [], text: "", error: "" },
    running: false,
    autoEnabled: true,
    autoSaving: false,
    schedule: { ...DAILY_SCHEDULE_DEFAULT },
    scheduleDraft: { ...DAILY_SCHEDULE_DEFAULT },
    scheduleSaving: false,
    scheduleSaved: false,
    scheduleError: "",
    schedulePicker: "",
    pickerHour: "00",
    pickerMinute: "00",
    pickerDelay: 1,
    pickerLeft: 0,
    loggedIn: hasLogin(ctx),
  });

  let disposed = false;
  let runPromise = null;
  let timers = [];
  let stopWatch = null;
  let disposeEntry = null;
  let settingsReady = Promise.resolve();
  let settingsTouched = false;
  const activatedAt = Date.now();
  let activeDay = beijingDate();
  let rolloverPlanDate = "";
  let rolloverPlanAt = 0;
  let rolloverTimer = null;
  let rolloverDue = false;

  /* 合并补丁，保留旧版本已有的其它设置字段 */
  const updateSettings = async function (patch) {
    let current = null;
    try {
      const saved = await ctx.storage.get(SETTINGS_KEY);
      if (saved && typeof saved === "object") current = saved;
    } catch (err) {
      current = null;
    }
    await ctx.storage.set(SETTINGS_KEY, Object.assign({}, current || {}, patch || {}));
  };
  settingsReady = (async function () {
    try {
      const saved = await ctx.storage.get(SETTINGS_KEY);
      if (!settingsTouched && saved && typeof saved === "object" && saved.autoSignEnabled === false) {
        state.autoEnabled = false;
      }
      if (!settingsTouched && saved && typeof saved === "object" && saved.schedule !== undefined) {
        const schedule = normalizeDailySchedule(saved.schedule);
        state.schedule = schedule;
        state.scheduleDraft = { ...schedule };
      }
    } catch (err) {
      /* 读取失败时沿用默认开启 */
    }
  })();

  const readRecord = async function () {
    try {
      return normalizeRecord(await ctx.storage.get(RECORD_KEY), beijingDate());
    } catch (err) {
      return createRecord(beijingDate());
    }
  };

  const loadHistory = async function () {
    try {
      const hs = await ctx.storage.get(HISTORY_KEY);
      state.history = Array.isArray(hs) ? hs : [];
    } catch (err) {
      state.history = [];
    }
  };

  const loadRecord = async function () {
    const rec = await readRecord();
    state.record = rec;
    await loadHistory();
    return rec;
  };

  const persistRecord = async function (rec) {
    try {
      await ctx.storage.set(RECORD_KEY, rec);
    } catch (err) {
      /* 本地状态已更新，持久化失败不阻断本次签到结果 */
    }
    state.record = Object.assign({}, rec);
    if (rec.done) {
      let list = [];
      try {
        const hs = await ctx.storage.get(HISTORY_KEY);
        list = Array.isArray(hs) ? hs : [];
      } catch (err) {
        list = [];
      }
      list = list.filter(function (x) { return x && x.date !== rec.date; });
      list.push({
        date: rec.date,
        claim: rec.claim ? rec.claim.state : "",
        upgrade: rec.upgrade ? rec.upgrade.state : "off",
        at: rec.updatedAt || Date.now(),
      });
      list.sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); });
      list = list.slice(0, HISTORY_LIMIT);
      state.history = list;
      try {
        await ctx.storage.set(HISTORY_KEY, list);
      } catch (err) {
        /* 历史记录仅用于展示，写入失败不阻断签到 */
      }
    }
  };

  const saveMonthSummary = async function(info) {
    try { await ctx.storage.set(MONTH_KEY, buildMonthSummary(info)); } catch (err) { /* 月度摘要仅用于展示，写入失败可稍后刷新 */ }
  };

  const refreshMonth = async function () {
    if (state.month.loading) return;
    state.loggedIn = hasLogin(ctx);
    if (!state.loggedIn) {
      state.month.loaded = true;
      state.month.month = "";
      state.month.items = null;
      state.month.total = 0;
      state.month.days = 0;
      state.month.types = [];
      state.month.byType = [];
      state.month.text = "";
      state.month.error = "未登录";
      await saveMonthSummary({ month: "", items: null, total: 0, days: 0, types: [], byType: [], text: "", error: "未登录" });
      return;
    }
    state.month.loading = true;
    try {
      const res = await ctx.kugou.user.getVipMonthRecord();
      const info = summarizeMonth(res);
      state.month.loaded = true;
      state.month.month = info.month || "";
      state.month.items = info.items || null;
      state.month.total = info.total || 0;
      state.month.days = info.days || 0;
      state.month.types = info.types || [];
      state.month.byType = Array.isArray(info.byType) ? info.byType : [];
      state.month.text = info.text;
      state.month.error = info.error || "";
      await saveMonthSummary(info);
    } catch (err) {
      state.month.loaded = true;
      state.month.month = "";
      state.month.items = null;
      state.month.total = 0;
      state.month.days = 0;
      state.month.types = [];
      state.month.byType = [];
      state.month.text = "";
      state.month.error = String((err && err.message) || err || "查询失败");
      await saveMonthSummary({ month: "", items: null, total: 0, days: 0, types: [], byType: [], text: "", error: state.month.error });
    } finally {
      state.month.loading = false;
    }
  };

  const scheduleMonthRefresh = function (delayMs) {
    const t = setTimeout(function () {
      if (!disposed) refreshMonth().catch(function () {});
    }, delayMs);
    timers.push(t);
  };

  const clearRolloverTimer = function () {
    if (rolloverTimer) {
      clearTimeout(rolloverTimer);
      rolloverTimer = null;
    }
  };

  /**
   * 为跨天挂机安排随机触发定时器：按设置的时间与延迟区间选出当天触发时刻，
   * 到点后以 rollover 原因执行签到。
   */
  const armRolloverPlan = function (today, now) {
    clearRolloverTimer();
    rolloverPlanDate = today;
    rolloverPlanAt = pickDailyScheduledTriggerAt(now, state.schedule);
    rolloverDue = false;
    const delay = Math.max(0, rolloverPlanAt - now);
    rolloverTimer = setTimeout(function () {
      rolloverTimer = null;
      if (disposed) return;
      rolloverDue = true;
      runDaily({ reason: "rollover" }).catch(function () {});
    }, delay);
    timers.push(rolloverTimer);
  };

  /** 用户修改跨天挂机设置时，如果今天正在等随机时间，按新设置重新随机 */
  const rescheduleRolloverIfPending = function () {
    if (!rolloverTimer || disposed) return;
    const now = Date.now();
    const today = beijingDate(now);
    if (rolloverPlanDate === today && activeDay === today && state.record && !state.record.done) {
      armRolloverPlan(today, now);
    }
  };

  const runDaily = function (opts) {
    const options = opts || {};
    const reason = options.reason || "auto";
    if (runPromise) return runPromise;

    runPromise = (async function () {
      if (disposed) return { skipped: true };
      await settingsReady.catch(function () {});
      if (!state.autoEnabled) return { skipped: true, disabled: true };
      const now = Date.now();
      const today = beijingDate(now);
      let rec = await readRecord();
      if (rec.done) return { skipped: true, rec: rec };
      if (today !== activeDay) {
        /* 自启、登录或重启后的首次签到立即执行；只有持续运行跨天时才进入随机计划 */
        const freshBoot = (reason === "startup" || reason === "login")
          && now - activatedAt < TICK_MS;
        activeDay = today;
        if (freshBoot) {
          clearRolloverTimer();
          rolloverPlanDate = today;
          rolloverPlanAt = now;
          rolloverDue = true;
        } else {
          armRolloverPlan(today, now);
        }
      }
      if (!options.force && rolloverPlanDate === today && !rolloverDue && now < rolloverPlanAt) {
        return { skipped: true, scheduled: true, rec: rec, planAt: rolloverPlanAt };
      }
      /* 合并启动、登录等短时间内的重复触发，15 秒内不重复请求 */
      if (!options.force && rec.date === today && rec.updatedAt && Date.now() - rec.updatedAt < 15000) {
        return { skipped: true, cooldown: true, rec: rec };
      }

      state.loggedIn = hasLogin(ctx);
      if (!state.loggedIn) return { skipped: true, notLoggedIn: true, rec: rec };
      if (rec.autoAttempts >= MAX_AUTO_ATTEMPTS) {
        if (!options.force) return { skipped: true, exhausted: true, rec: rec };
        rec.autoAttempts = 0;
      }
      rec.autoAttempts += 1;
      rec.date = today;
      rec.source = reason;
      rec.updatedAt = Date.now();
      state.running = true;

      let claimStep = null;
      let upgradeStep = null;
      try {
        const claimRes = await invokeWithVerify(ctx, function () { return ctx.kugou.user.claimDayVip(today); });
        claimStep = toStep(claimRes);
        rec.claim = claimStep;
        await persistRecord(rec);

        const claimOk = claimStep.state !== "fail";
        if (claimOk) {
          await sleep(claimUpgradeDelayMs());
          const upRes = await invokeWithVerify(ctx, function () { return ctx.kugou.user.upgradeDayVip(); });
          upgradeStep = toStep(upRes);
          rec.upgrade = upgradeStep;
        } else {
          upgradeStep = { state: "skip", ok: false, status: null, code: 0, msg: "签到未完成", at: Date.now() };
          rec.upgrade = upgradeStep;
        }

        const upgradeOk = !!(upgradeStep && (upgradeStep.state === "ok" || upgradeStep.state === "already"));
        rec.done = claimOk && upgradeOk;
        rec.updatedAt = Date.now();
        await persistRecord(rec);
      } catch (err) {
        rec.updatedAt = Date.now();
        await persistRecord(rec).catch(function () {});
        state.running = false;
        return { rec: rec, error: String((err && err.message) || err) };
      } finally {
        state.running = false;
      }

      if (rec.done) refreshMonth().catch(function () {});
      return { rec: rec, claimStep: claimStep, upgradeStep: upgradeStep };
    })().finally(function () {
      runPromise = null;
    });
    return runPromise;
  };

  /* ---------------- 「更多应用」入口与状态面板 ---------------- */

  const setupEntry = function () {
    const canRender = typeof vue.h === "function"
      && typeof vue.defineComponent === "function"
      && typeof vue.ref === "function"
      && ctx.ui && ctx.ui.components && ctx.ui.components.Switch
      && ctx.ui && typeof ctx.ui.teleport === "function"
      && ctx.ui.titlebar && typeof ctx.ui.titlebar.register === "function"
      && ctx.css && typeof ctx.css.inject === "function";
    if (!canRender) return null;

    const h = vue.h;
    const ref = vue.ref;
    const defineComponent = vue.defineComponent;
    const Switch = typeof vue.defineAsyncComponent === "function"
      ? vue.defineAsyncComponent(ctx.ui.components.Switch)
      : ctx.ui.components.Switch;
    const panelOpen = ref(false);
    const panelBusy = ref(false);
    const disposers = [];
    let cleaned = false;

    /* 对齐主程序 SettingsTimePicker：时间两列循环滚动；延迟单列且只列出合法候选 */
    const PICKER_PANEL_WIDTH = 124;
    const PICKER_WHEEL_STEP_PIXELS = 32;
    const PICKER_WHEEL_NOTCH_MIN_PIXELS = 48;
    const PICKER_VISIBLE_ROWS = 3;
    const PICKER_HOURS = Array.from({ length: 24 }, function (_, index) { return pad2(index); });
    const PICKER_MINUTES = Array.from({ length: 60 }, function (_, index) { return pad2(index); });
    const pickerWheelRemainders = { hour: 0, minute: 0, delay: 0 };
    let pickerRoot = null;

    const parsePickerTime = function (value) {
      const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value || ""));
      return match ? { hour: match[1], minute: match[2] } : { hour: "00", minute: "00" };
    };

    const buildPickerWindow = function (values, current) {
      const count = values.length;
      if (!count) return [];
      const found = values.indexOf(current);
      const index = found >= 0 ? found : 0;
      return Array.from({ length: PICKER_VISIBLE_ROWS }, function (_, offset) {
        const shift = offset - Math.floor(PICKER_VISIBLE_ROWS / 2);
        return values[(index + shift + count) % count];
      });
    };

    const delayPickerOptions = function (unit) {
      const currentMin = Number(state.scheduleDraft.delayMin);
      const currentMax = Number(state.scheduleDraft.delayMax);
      if (unit === "min") {
        const upper = Number.isInteger(currentMax) && currentMax >= 2 && currentMax <= DAILY_DELAY_MAX_MINUTES
          ? currentMax - 1
          : DAILY_DELAY_MAX_MINUTES - 1;
        return Array.from({ length: upper }, function (_, index) { return index + 1; });
      }
      const lower = Number.isInteger(currentMin) && currentMin >= 1 && currentMin < DAILY_DELAY_MAX_MINUTES
        ? currentMin + 1
        : 2;
      return Array.from(
        { length: DAILY_DELAY_MAX_MINUTES - lower + 1 },
        function (_, index) { return lower + index; }
      );
    };

    const getPickerValues = function (part) {
      if (part === "hour") return PICKER_HOURS;
      if (part === "minute") return PICKER_MINUTES;
      return delayPickerOptions(part);
    };

    const getPickerCurrent = function (part) {
      if (part === "hour") return state.pickerHour;
      if (part === "minute") return state.pickerMinute;
      return state.pickerDelay;
    };

    const setPickerDraft = function (part, value) {
      if (part === "hour") state.pickerHour = String(value);
      else if (part === "minute") state.pickerMinute = String(value);
      else state.pickerDelay = Number(value);
    };

    const closePicker = function () {
      state.schedulePicker = "";
      pickerRoot = null;
      pickerWheelRemainders.hour = 0;
      pickerWheelRemainders.minute = 0;
      pickerWheelRemainders.delay = 0;
    };

    const focusPickerList = function () {
      Promise.resolve().then(function () {
        if (!pickerRoot || !state.schedulePicker) return;
        const list = typeof pickerRoot.querySelector === "function"
          ? pickerRoot.querySelector("[data-dvs-picker-focus='true']")
          : null;
        if (list && typeof list.focus === "function") list.focus({ preventScroll: true });
      });
    };

    const openPicker = function (unit, event) {
      if (state.scheduleSaving) return;
      if (state.schedulePicker === unit) {
        closePicker();
        return;
      }
      const trigger = event && event.currentTarget;
      const wrap = trigger && typeof trigger.closest === "function"
        ? trigger.closest(".dvs-schedule-fields")
        : null;
      let left = 0;
      if (trigger && wrap) {
        left = Math.round(trigger.offsetLeft + (trigger.offsetWidth - PICKER_PANEL_WIDTH) / 2);
        left = Math.max(0, Math.min(Math.max(0, wrap.clientWidth - PICKER_PANEL_WIDTH), left));
      }
      state.pickerLeft = left;
      state.schedulePicker = unit;
      state.scheduleError = "";
      pickerWheelRemainders.hour = 0;
      pickerWheelRemainders.minute = 0;
      pickerWheelRemainders.delay = 0;
      if (unit === "time") {
        const parsed = parsePickerTime(state.scheduleDraft.time);
        state.pickerHour = parsed.hour;
        state.pickerMinute = parsed.minute;
      } else {
        const options = delayPickerOptions(unit);
        const current = Number(unit === "min" ? state.scheduleDraft.delayMin : state.scheduleDraft.delayMax);
        state.pickerDelay = options.indexOf(current) >= 0 ? current : (options[0] || DAILY_DELAY_MIN_MINUTES);
      }
      pickerRoot = null;
      focusPickerList();
    };

    const applyPickerValue = function (unit, value) {
      if (unit === "time") state.scheduleDraft.time = String(value);
      else if (unit === "min") state.scheduleDraft.delayMin = Number(value);
      else if (unit === "max") state.scheduleDraft.delayMax = Number(value);
      state.scheduleSaved = false;
      state.scheduleError = "";
      closePicker();
      return saveSchedule();
    };

    const confirmPicker = function () {
      const unit = state.schedulePicker;
      if (!unit) return;
      if (unit === "time") applyPickerValue("time", state.pickerHour + ":" + state.pickerMinute);
      else applyPickerValue(unit, state.pickerDelay);
    };

    const usePickerNow = function () {
      const nowValue = formatBeijingTime(Date.now());
      if (!nowValue) return;
      const parsed = parsePickerTime(nowValue);
      state.pickerHour = parsed.hour;
      state.pickerMinute = parsed.minute;
      pickerWheelRemainders.hour = 0;
      pickerWheelRemainders.minute = 0;
    };

    const stepPicker = function (part, steps) {
      const values = getPickerValues(part);
      if (!values.length) return;
      const current = getPickerCurrent(part);
      const found = values.indexOf(current);
      const index = Math.max(0, found);
      const next = (((index + steps) % values.length) + values.length) % values.length;
      setPickerDraft(part, values[next]);
    };

    const handlePickerWheel = function (part, event) {
      if (event && typeof event.preventDefault === "function") event.preventDefault();
      if (!event) return;
      const normalizedDelta =
        event.deltaMode === 1
          ? event.deltaY * PICKER_WHEEL_STEP_PIXELS
          : event.deltaMode === 2
            ? event.deltaY * 94
            : event.deltaY;
      if (!normalizedDelta) return;
      const direction = Math.sign(normalizedDelta);
      const key = part === "hour" || part === "minute" ? part : "delay";
      if (Math.abs(normalizedDelta) >= PICKER_WHEEL_NOTCH_MIN_PIXELS) {
        pickerWheelRemainders[key] = 0;
        stepPicker(part, direction);
        return;
      }
      if (direction !== Math.sign(pickerWheelRemainders[key])) pickerWheelRemainders[key] = 0;
      pickerWheelRemainders[key] += normalizedDelta;
      const steps = Math.trunc(pickerWheelRemainders[key] / PICKER_WHEEL_STEP_PIXELS);
      if (steps === 0) return;
      pickerWheelRemainders[key] -= steps * PICKER_WHEEL_STEP_PIXELS;
      stepPicker(part, steps);
    };

    const handlePickerKeydown = function (part, event) {
      if (!event) return;
      if (event.key === "Escape") {
        if (typeof event.preventDefault === "function") event.preventDefault();
        closePicker();
        return;
      }
      const values = getPickerValues(part);
      if (!values.length) return;
      if (event.key === "Home") {
        if (typeof event.preventDefault === "function") event.preventDefault();
        setPickerDraft(part, values[0]);
        return;
      }
      if (event.key === "End") {
        if (typeof event.preventDefault === "function") event.preventDefault();
        setPickerDraft(part, values[values.length - 1]);
        return;
      }
      let steps = 0;
      if (event.key === "ArrowDown") steps = 1;
      else if (event.key === "ArrowUp") steps = -1;
      else if (event.key === "PageDown") steps = PICKER_VISIBLE_ROWS;
      else if (event.key === "PageUp") steps = -PICKER_VISIBLE_ROWS;
      else return;
      if (typeof event.preventDefault === "function") event.preventDefault();
      stepPicker(part, steps);
    };

    const refreshPanel = async function () {
      if (panelBusy.value || disposed) return;
      panelBusy.value = true;
      state.loggedIn = hasLogin(ctx);
      try {
        await loadRecord();
        if (hasLogin(ctx)) await refreshMonth();
      } catch (err) {
        /* 面板刷新失败不清空已展示的本地记录 */
      } finally {
        panelBusy.value = false;
      }
    };

    const openPanel = function () {
      if (disposed || panelOpen.value) return;
      panelOpen.value = true;
      refreshPanel().catch(function () {});
    };

    const closePanel = function () {
      closePicker();
      panelOpen.value = false;
    };

    const panelStatusText = function (rec) {
      if (!state.loggedIn) return "未登录";
      if (state.running) return "正在签到…";
      if (rec.done) return describeDailyResult(rec);
      const today = beijingDate();
      if (rolloverPlanDate === today && !rolloverDue && Date.now() < rolloverPlanAt) return "等待跨天签到";
      if (rec.claim || rec.upgrade) return describeDailyResult(rec);
      if (!state.autoEnabled) return "已关闭";
      return "未签到";
    };

    const toggleAutoSign = async function (next) {
      const val = !!next;
      if (state.autoSaving || disposed) return;
      const previous = state.autoEnabled;
      settingsTouched = true;
      state.autoSaving = true;
      state.autoEnabled = val;
      try {
        await settingsReady.catch(function () {});
        await updateSettings({ autoSignEnabled: val });
        if (val && !disposed) {
          runDaily({ reason: "toggle_on", force: true }).catch(function () {});
        }
      } catch (err) {
        state.autoEnabled = previous;
      } finally {
        state.autoSaving = false;
      }
    };

    const saveSchedule = async function () {
      if (state.scheduleSaving || disposed) return;
      closePicker();
      const checked = validateDailySchedule(state.scheduleDraft);
      if (!checked.ok) {
        state.scheduleError = checked.error;
        state.scheduleSaved = false;
        return;
      }
      const previous = state.schedule;
      settingsTouched = true;
      state.scheduleSaving = true;
      state.scheduleError = "";
      state.scheduleSaved = false;
      try {
        await settingsReady.catch(function () {});
        await updateSettings({ schedule: checked.schedule });
        state.schedule = checked.schedule;
        state.scheduleDraft = { ...checked.schedule };
        state.scheduleSaved = true;
        rescheduleRolloverIfPending();
      } catch (err) {
        state.schedule = previous;
        state.scheduleError = "保存失败，请稍后重试";
      } finally {
        state.scheduleSaving = false;
      }
    };

    const DIALOG_CSS = `
.dvs-dialog-mask {
  position: fixed; inset: 0; z-index: 9999;
  background: rgba(0,0,0,0.35);
  display: flex; align-items: center; justify-content: center;
  animation: dvs-fade-in 0.15s ease;
}
.dvs-dialog {
  background: var(--color-bg-elevated, #ffffff);
  color: var(--color-text-main, #1f2329);
  border: 1px solid var(--border-subtle, rgba(127,127,127,0.18));
  border-radius: 14px;
  box-shadow: 0 8px 32px rgba(0,0,0,0.18);
  width: 400px; max-width: calc(100vw - 48px);
  height: min(600px, calc(100vh - 16px));
  max-height: calc(100vh - 16px);
  overflow: hidden;
  padding: 20px;
  display: flex;
  flex-direction: column;
  animation: dvs-scale-in 0.18s cubic-bezier(0.34,1.56,0.64,1);
  position: relative;
  box-sizing: border-box;
}
.dvs-dialog-header {
  display: flex; align-items: center; gap: 8px;
  margin-bottom: 10px;
  flex-shrink: 0;
}
.dvs-dialog-title {
  font-size: 15px; font-weight: 700;
  color: var(--color-text-main, #1f2329);
  margin-right: auto;
}
.dvs-refresh-btn {
  cursor: pointer; font: inherit; font-size: 12px;
  padding: 3px 10px; border-radius: 6px;
  background: var(--control-muted-bg, rgba(127,127,127,0.16));
  color: inherit; border: none;
  transition: opacity 0.15s, background 0.15s;
}
.dvs-refresh-btn:hover { background: var(--control-hover-bg, rgba(127,127,127,0.24)); }
.dvs-refresh-btn:disabled { opacity: 0.45; cursor: default; }
.dvs-dialog-close {
  width: 28px; height: 28px; padding: 0;
  display: inline-flex; align-items: center; justify-content: center;
  border-radius: 50%; background: transparent; border: none;
  color: var(--color-text-main, #1f2329); opacity: 0.55;
  cursor: pointer; font-size: 16px; line-height: 1;
  transition: opacity 0.15s, background 0.15s;
}
.dvs-dialog-close:hover { opacity: 1; background: var(--control-hover-bg, rgba(0,0,0,0.06)); }
.dvs-body {
  flex: 1; min-height: 0;
  display: flex; flex-direction: column;
}
.dvs-body > * { flex-shrink: 0; }
.dvs-body > .dvs-history-card {
  flex: 1; min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--control-muted-bg, rgba(127,127,127,0.24)) transparent;
}
.dvs-history-card::-webkit-scrollbar { width: 6px; }
.dvs-history-card::-webkit-scrollbar-track { background: transparent; }
.dvs-history-card::-webkit-scrollbar-thumb {
  background: var(--control-muted-bg, rgba(127,127,127,0.24));
  border-radius: 999px;
}
.dvs-hero {
  border: 1px solid var(--border-subtle, rgba(127,127,127,0.18));
  border-radius: 12px;
  padding: 12px 14px;
  background: var(--control-muted-bg, rgba(127,127,127,0.08));
  margin-bottom: 8px;
}
.dvs-hero-label { font-size: 12px; opacity: 0.62; }
.dvs-hero-value { font-size: 19px; font-weight: 700; margin-top: 3px; }
.dvs-switch-row {
  display: flex; align-items: center; gap: 10px;
  margin: 2px 2px 10px;
}
.dvs-switch-label { font-size: 13px; font-weight: 600; }
.dvs-switch-hint { font-size: 12px; opacity: 0.55; }
.dvs-card {
  border: 1px solid var(--border-subtle, rgba(127,127,127,0.18));
  border-radius: 12px;
  padding: 4px 14px;
}
.dvs-row {
  display: flex; justify-content: space-between; align-items: flex-start; gap: 14px;
  padding: 9px 0; font-size: 13px;
  border-bottom: 1px solid var(--border-subtle, rgba(127,127,127,0.14));
}
.dvs-row:last-child { border-bottom: none; }
.dvs-row-label { opacity: 0.62; flex-shrink: 0; }
.dvs-row-value { text-align: right; word-break: break-word; min-width: 0; }
.dvs-vip-list { display: inline-flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; }
.dvs-vip-chip {
  display: inline-flex; align-items: center;
  padding: 2px 8px; border-radius: 999px;
  background: var(--control-muted-bg, rgba(127,127,127,0.14));
  font-size: 12px; font-weight: 600; line-height: 1.5;
}
.dvs-empty { padding: 9px 0; font-size: 12.5px; opacity: 0.58; }
.dvs-section-head {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  min-height: 24px; margin: 10px 2px 6px;
}
.dvs-section-title { font-size: 12px; font-weight: 600; opacity: 0.6; flex-shrink: 0; }
.dvs-month-summary {
  display: flex; justify-content: flex-end; min-width: 0;
  font-size: 12px; text-align: right;
}
.dvs-schedule {
  border: 1px solid var(--border-subtle, rgba(127,127,127,0.18));
  border-radius: 12px;
  padding: 8px 12px;
  margin-top: 10px;
}
.dvs-schedule-title { font-size: 12.5px; font-weight: 600; }
.dvs-schedule-desc { font-size: 11.5px; line-height: 1.5; opacity: 0.58; margin-top: 2px; }
.dvs-schedule-fields {
  position: relative;
  display: grid; grid-template-columns: 1.15fr 1fr 1fr; gap: 8px;
  margin-top: 6px;
}
.dvs-field { display: flex; flex-direction: column; gap: 3px; font-size: 11.5px; }
.dvs-field > span:first-child { opacity: 0.72; }
.dvs-picker-trigger {
  display: inline-flex; align-items: center; gap: 8px;
  width: 100%; height: 36px; padding: 0 var(--field-padding-x, 12px);
  box-sizing: border-box; border: 0; overflow: hidden;
  border-radius: var(--radius-control, 8px);
  background: var(--field-bg, var(--control-muted-bg, rgba(127,127,127,0.08)));
  color: var(--color-text-main, #1f2329);
  box-shadow: var(--control-neutral-action-shadow, 0 1px 2px rgba(0,0,0,0.06));
  font: inherit; font-size: var(--field-font-size, 13px); font-weight: var(--field-font-weight, 500);
  font-variant-numeric: tabular-nums;
  cursor: pointer; text-align: left;
  transition: background-color 0.15s, color 0.15s, box-shadow 0.15s;
}
.dvs-picker-trigger:hover:not(:disabled):not(.is-open) {
  background: var(--control-hover-bg, rgba(127,127,127,0.16));
}
.dvs-picker-trigger.is-open {
  background: var(--control-active-bg, rgba(37,99,235,0.12));
  color: var(--color-primary-text, #2563eb);
  box-shadow: var(--control-active-shadow, 0 1px 2px rgba(0,0,0,0.06));
}
.dvs-picker-trigger:disabled { opacity: 0.5; cursor: not-allowed; }
.dvs-picker-trigger:focus-visible {
  outline: none; box-shadow: inset 0 0 0 1px var(--color-primary-text, currentColor);
}
.dvs-picker-icon, .dvs-picker-arrow { flex-shrink: 0; color: var(--color-text-secondary, currentColor); }
.dvs-picker-arrow { transition: transform 0.15s; }
.dvs-picker-trigger.is-open .dvs-picker-arrow { transform: rotate(180deg); }
.dvs-picker-value {
  flex: 1; min-width: 0; color: inherit; letter-spacing: 0.01em;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.dvs-picker-popover {
  position: absolute; top: calc(100% + 4px); z-index: 30;
  width: 124px; padding: 6px; box-sizing: border-box; user-select: none;
  background: var(--floating-surface-bg, var(--color-bg-elevated, #ffffff));
  border: 1px solid var(--surface-outline, var(--border-subtle, rgba(127,127,127,0.18)));
  border-radius: var(--radius-popover, 10px);
  box-shadow: var(--shadow-elevated, 0 8px 24px rgba(0,0,0,0.16));
}
.dvs-picker-panel { display: flex; flex-direction: column; gap: 2px; }
.dvs-picker-columns {
  display: flex; align-items: flex-start; justify-content: center; gap: 2px;
}
.dvs-picker-column {
  display: flex; flex-direction: column; align-items: stretch; gap: 2px; width: 50px;
}
.dvs-picker-list {
  position: relative; display: flex; flex-direction: column; gap: 2px;
  box-sizing: border-box; height: 94px; padding: 0; overflow: hidden;
  border-radius: var(--radius-control, 8px); outline: none;
  scrollbar-width: none; -ms-overflow-style: none;
}
.dvs-picker-list::-webkit-scrollbar { display: none; }
.dvs-picker-option {
  box-sizing: border-box; flex-shrink: 0; width: 100%; height: 30px; padding: 0;
  border: 0; border-radius: var(--radius-control, 8px);
  background: transparent; color: var(--color-text-main, #1f2329);
  font: inherit; font-size: var(--field-font-size, 13px); font-weight: 600;
  line-height: 20px; font-variant-numeric: tabular-nums;
  cursor: pointer; transition: background-color 0.15s, color 0.15s;
}
.dvs-picker-option:hover:not([data-selected="true"]) {
  background: var(--control-hover-bg, rgba(127,127,127,0.16));
}
.dvs-picker-option[data-selected="true"] {
  color: var(--color-primary-text, #2563eb);
  background: var(--control-active-bg, rgba(37,99,235,0.12));
}
.dvs-picker-option[data-selected="true"]:hover {
  background: var(--control-accent-hover-bg, rgba(37,99,235,0.18));
}
.dvs-picker-option:focus-visible {
  outline: none; box-shadow: inset 0 0 0 1px var(--color-primary-text, currentColor);
}
.dvs-picker-footer {
  display: flex; align-items: center; justify-content: space-between;
  gap: 4px; padding: 0 2px;
}
.dvs-picker-range-note {
  padding-left: 6px; font-size: 11px; opacity: 0.58; white-space: nowrap;
}
.dvs-picker-quick, .dvs-picker-confirm {
  height: 26px; padding: 0 8px; border: 0;
  border-radius: var(--radius-control, 8px);
  font: inherit; font-size: 12px; font-weight: 600; line-height: 26px; cursor: pointer;
  transition: background-color 0.15s, color 0.15s;
}
.dvs-picker-quick { color: var(--color-text-secondary, inherit); background: transparent; }
.dvs-picker-quick:hover, .dvs-picker-quick:focus-visible {
  color: var(--color-text-main, #1f2329);
  background: var(--control-hover-bg, rgba(127,127,127,0.16));
}
.dvs-picker-confirm {
  color: var(--color-primary-text, #ffffff);
  background: var(--control-active-bg, #2563eb);
  box-shadow: var(--control-active-shadow, 0 1px 2px rgba(0,0,0,0.06));
}
.dvs-picker-confirm:hover, .dvs-picker-confirm:focus-visible {
  background: var(--control-accent-hover-bg, #1d4ed8);
}
.dvs-picker-quick:focus-visible, .dvs-picker-confirm:focus-visible {
  outline: none; box-shadow: inset 0 0 0 1px var(--color-primary-text, currentColor);
}
.dvs-schedule-foot { margin-top: 6px; }
.dvs-schedule-preview { font-size: 11.5px; opacity: 0.68; }
.dvs-schedule-msg { font-size: 11.5px; margin-top: 5px; opacity: 0.72; }
.dvs-schedule-msg.is-error { color: #dc2626; opacity: 1; }
.dvs-history-item {
  display: flex; justify-content: space-between; gap: 12px;
  padding: 7px 2px; font-size: 12.5px;
  border-bottom: 1px solid var(--border-subtle, rgba(127,127,127,0.14));
  flex-shrink: 0;
}
.dvs-history-item:last-child { border-bottom: none; }
.dvs-history-date {
  opacity: 0.62; flex-shrink: 0; white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.dvs-history-type { opacity: 0.86; text-align: right; white-space: nowrap; font-weight: 500; }
@keyframes dvs-fade-in { from { opacity: 0; } to { opacity: 1; } }
@keyframes dvs-scale-in { from { opacity: 0; transform: scale(0.94); } to { opacity: 1; transform: scale(1); } }
`;

    const renderPickerClock = function () {
      return h("svg", {
        class: "dvs-picker-icon", viewBox: "0 0 24 24", width: 15, height: 15,
        fill: "none", stroke: "currentColor", "stroke-width": 2,
        "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true",
      }, [
        h("circle", { cx: 12, cy: 12, r: 9 }),
        h("path", { d: "M12 7v5l3 2" }),
      ]);
    };

    const renderPickerArrow = function () {
      return h("svg", {
        class: "dvs-picker-arrow", viewBox: "0 0 24 24", width: 14, height: 14,
        fill: "none", stroke: "currentColor", "stroke-width": 2,
        "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true",
      }, [h("path", { d: "M6 9l6 6 6-6" })]);
    };

    const renderPickerTrigger = function (unit, label, text, withClock) {
      const open = state.schedulePicker === unit;
      return h("button", {
        type: "button",
        class: ["dvs-picker-trigger", open ? "is-open" : ""],
        disabled: state.scheduleSaving,
        "aria-label": label,
        "aria-haspopup": "dialog",
        "aria-expanded": open,
        onClick: function (e) { openPicker(unit, e); },
      }, [
        withClock ? renderPickerClock() : null,
        h("span", { class: "dvs-picker-value" }, String(text)),
        renderPickerArrow(),
      ]);
    };

    const renderPickerColumn = function (part, values, current, ariaLabel, focus) {
      const visible = buildPickerWindow(values, current);
      return h("div", { class: "dvs-picker-column" }, [
        h("div", {
          class: "dvs-picker-list",
          role: "listbox",
          tabindex: "0",
          "aria-label": ariaLabel,
          "data-dvs-picker-focus": focus ? "true" : "false",
          onWheel: function (e) { handlePickerWheel(part, e); },
          onKeydown: function (e) { handlePickerKeydown(part, e); },
        }, visible.map(function (value, index) {
          const selected = index === 1;
          return h("button", {
            type: "button",
            role: "option",
            class: "dvs-picker-option",
            key: part + "-" + String(value) + "-" + index,
            "data-value": String(value),
            "data-selected": selected ? "true" : "false",
            "aria-selected": selected ? "true" : "false",
            tabindex: "-1",
            onClick: function () { setPickerDraft(part, value); },
          }, String(value));
        })),
      ]);
    };

    const renderPickerPopover = function () {
      const unit = state.schedulePicker;
      if (!unit) return null;
      const isTime = unit === "time";
      const columns = isTime
        ? [
            renderPickerColumn("hour", PICKER_HOURS, state.pickerHour, "签到时间小时", true),
            renderPickerColumn("minute", PICKER_MINUTES, state.pickerMinute, "签到时间分钟", false),
          ]
        : [renderPickerColumn(
            unit,
            delayPickerOptions(unit),
            state.pickerDelay,
            unit === "min" ? "最小延迟候选值" : "最大延迟候选值",
            true
          )];
      const pickerLabel = isTime
        ? "跨天挂机签到时间选择"
        : (unit === "min" ? "随机最小延迟分钟选择" : "随机最大延迟分钟选择");
      return h("div", {
        class: "dvs-picker-popover",
        style: { left: state.pickerLeft + "px" },
        onClick: function (e) {
          if (e && typeof e.stopPropagation === "function") e.stopPropagation();
        },
      }, [
        h("div", {
          class: "dvs-picker-panel",
          role: "dialog",
          "aria-label": pickerLabel,
          ref: function (el) { pickerRoot = el; },
        }, [
          h("div", { class: "dvs-picker-columns" }, columns),
          h("div", { class: "dvs-picker-footer" }, isTime
            ? [
                h("button", {
                  type: "button", class: "dvs-picker-quick", onClick: usePickerNow,
                }, "此刻"),
                h("button", {
                  type: "button", class: "dvs-picker-confirm", onClick: confirmPicker,
                }, "确定"),
              ]
            : [
                h("span", { class: "dvs-picker-range-note" }, "分钟"),
                h("button", {
                  type: "button", class: "dvs-picker-confirm", onClick: confirmPicker,
                }, "确定"),
              ]),
        ]),
      ]);
    };

    const StatusContent = defineComponent({
      setup() {
        return () => {
          const rec = state.record || createRecord(beijingDate());
          const month = state.month || {};
          const draftCheck = validateDailySchedule(state.scheduleDraft);
          const scheduleRange = draftCheck.ok ? formatDailyScheduleRange(draftCheck.schedule) : "";
          const byType = Array.isArray(month.byType)
            ? month.byType.filter(function (row) { return row && row.type && Number(row.days) > 0; })
            : [];
          const monthContent = month.loading
            ? "查询中…"
            : (month.error
              ? "查询失败：" + month.error
              : (byType.length
                ? h("span", { class: "dvs-vip-list" }, byType.map(function (row) {
                    return h("span", { class: "dvs-vip-chip", key: String(row.type) }, row.days + "天" + row.type);
                  }))
                : (month.days > 0 ? month.days + " 天" : "暂无记录")));
          const monthKey = beijingDate().slice(0, 7);
          const records = month.month === monthKey
            ? buildMonthlyRecords(month.items, state.history)
            : [];
          const recordRows = records.length
            ? records.map(function (item, index) {
                return h("div", {
                  class: "dvs-history-item",
                  key: item.date + "-" + item.vipType + "-" + index,
                }, [
                  h("span", { class: "dvs-history-date" },
                    item.date + (item.time ? " " + item.time : "")),
                  h("span", { class: "dvs-history-type" }, item.vipType),
                ]);
              })
            : [h("div", { class: "dvs-empty" },
                month.loading ? "查询中…" : (month.error ? "查询失败：" + month.error : "暂无记录"))];
          return h("div", { class: "dvs-body" }, [
            h("div", { class: "dvs-hero" }, [
              h("div", { class: "dvs-hero-label" }, "签到状态"),
              h("div", { class: "dvs-hero-value" }, panelStatusText(rec)),
            ]),
            h("div", { class: "dvs-switch-row" }, [
              h("span", { class: "dvs-switch-label" }, "自动签到"),
              h(Switch, {
                modelValue: state.autoEnabled,
                "onUpdate:modelValue": toggleAutoSign,
                disabled: state.autoSaving,
                "aria-label": "自动签到开关",
              }),
              !state.autoEnabled ? h("span", { class: "dvs-switch-hint" }, "已关闭，仅查看状态") : null,
            ]),
            h("div", { class: "dvs-schedule" }, [
              h("div", { class: "dvs-schedule-title" }, "跨天挂机签到时间"),
              h("div", { class: "dvs-schedule-desc" },
                "仅长期不关机跨零点时兜底；自启/重启后的首次签到仍立即执行。"),
              h("div", { class: "dvs-schedule-fields" }, [
                h("div", { class: "dvs-field" }, [
                  h("span", null, "签到时间"),
                  renderPickerTrigger("time", "跨天挂机签到时间", state.scheduleDraft.time, true),
                ]),
                h("div", { class: "dvs-field" }, [
                  h("span", null, "最小延迟"),
                  renderPickerTrigger(
                    "min", "随机最小延迟分钟", state.scheduleDraft.delayMin + " 分钟", false
                  ),
                ]),
                h("div", { class: "dvs-field" }, [
                  h("span", null, "最大延迟"),
                  renderPickerTrigger(
                    "max", "随机最大延迟分钟", state.scheduleDraft.delayMax + " 分钟", false
                  ),
                ]),
                renderPickerPopover(),
              ]),
              h("div", { class: "dvs-schedule-foot" }, [
                h("span", { class: "dvs-schedule-preview" },
                  draftCheck.ok ? "实际触发区间：每天 " + scheduleRange : (state.scheduleError || "请检查输入")),
              ]),
              state.scheduleError
                ? h("div", { class: "dvs-schedule-msg is-error", role: "alert" }, state.scheduleError)
                : (state.scheduleSaving
                  ? h("div", { class: "dvs-schedule-msg", role: "status" }, "保存中…")
                  : (state.scheduleSaved ? h("div", { class: "dvs-schedule-msg", role: "status" }, "已保存") : null)),
            ]),
            h("div", { class: "dvs-section-head" }, [
              h("span", { class: "dvs-section-title" }, "本月记录"),
              h("span", { class: "dvs-month-summary" }, [monthContent]),
            ]),
            h("div", { class: "dvs-card dvs-history-card" }, recordRows),
          ]);
        };
      },
    });

    const DialogRoot = defineComponent({
      setup() {
        return () =>
          panelOpen.value
            ? h("div", {
                class: "dvs-dialog-mask",
                role: "dialog",
                "aria-modal": "true",
                "aria-label": "自动签到状态",
                onClick: function (e) { if (e.target === e.currentTarget) closePanel(); },
              }, [
                h("div", {
                  class: "dvs-dialog",
                  onClick: function (e) {
                    if (
                      state.schedulePicker
                      && e
                      && e.target
                      && typeof e.target.closest === "function"
                      && !e.target.closest(".dvs-picker-popover")
                      && !e.target.closest(".dvs-picker-trigger")
                    ) {
                      closePicker();
                    }
                  },
                }, [
                  h("div", { class: "dvs-dialog-header" }, [
                    h("span", { class: "dvs-dialog-title" }, "自动签到领VIP"),
                    h("button", {
                      type: "button",
                      class: "dvs-refresh-btn",
                      "aria-label": "刷新签到状态",
                      disabled: panelBusy.value,
                      onClick: function () { refreshPanel().catch(function () {}); },
                    }, panelBusy.value ? "刷新中…" : "刷新"),
                    h("button", {
                      type: "button",
                      class: "dvs-dialog-close",
                      "aria-label": "关闭自动签到面板",
                      onClick: closePanel,
                    }, "✕"),
                  ]),
                  h(StatusContent),
                ]),
              ])
            : null;
      },
    });

    try {
      const cssDispose = ctx.css.inject(DIALOG_CSS, { id: "dvs-dialog-style" });
      if (typeof cssDispose === "function") disposers.push(cssDispose);
      const teleportDispose = ctx.ui.teleport(DialogRoot, { id: "daily-vip-signin-dialog" });
      if (typeof teleportDispose === "function") disposers.push(teleportDispose);
      if (ctx.ui.titlebar && typeof ctx.ui.titlebar.register === "function") {
        const titlebarDispose = ctx.ui.titlebar.register({
          id: "daily-vip-signin",
          title: "自动签到",
          icon: "tabler:calendar-check",
          tooltip: "自动签到领VIP",
          defaultPlacement: "toolbar",
          order: 110,
          onClick: openPanel,
        });
        if (typeof titlebarDispose === "function") disposers.push(titlebarDispose);
      }
    } catch (err) {
      for (let i = disposers.length - 1; i >= 0; i -= 1) {
        try { disposers[i](); } catch (e) { /* 注册失败回滚：单个入口释放失败不影响其余清理 */ }
      }
      return null;
    }

    return function () {
      if (cleaned) return;
      cleaned = true;
      for (let i = disposers.length - 1; i >= 0; i -= 1) {
        try { disposers[i](); } catch (err) { /* 清理单个入口失败不影响其余释放 */ }
      }
      disposers.length = 0;
    };
  };

  disposeEntry = setupEntry();

  /* ---------------- 定时：启动后延迟 + 跨天/失败重试巡检 + 登录后补签 ---------------- */

  const scheduleAfter = function (delayMs, reason) {
    const t = setTimeout(function () {
      if (!disposed) runDaily({ reason: reason }).catch(function () {});
    }, delayMs);
    timers.push(t);
  };

  const tick = async function () {
    if (disposed) return;
    await settingsReady.catch(function () {});
    if (!state.autoEnabled) return;
    state.loggedIn = hasLogin(ctx);
    const today = beijingDate();
    const rec = await readRecord();
    state.record = rec;
    if (rec.done) return;
    if (rec.date === today) {
      if (rec.autoAttempts >= MAX_AUTO_ATTEMPTS) return;
      if (rec.updatedAt && Date.now() - rec.updatedAt < retryIntervalMs(rec)) return;
    }
    if (!state.loggedIn) return;
    runDaily({ reason: "tick" }).catch(function () {});
  };

  loadRecord().catch(function () {});
  scheduleAfter(STARTUP_DELAY_MS, "startup");
  scheduleMonthRefresh(STARTUP_DELAY_MS);
  timers.push(setInterval(function () { tick().catch(function () {}); }, TICK_MS));

  try {
    stopWatch = vue.watch(
      function () {
        return ctx.pinia && ctx.pinia.state && ctx.pinia.state.value && ctx.pinia.state.value.user && ctx.pinia.state.value.user.info
          ? ctx.pinia.state.value.user.info.token
          : "";
      },
      function (token) {
        state.loggedIn = !!token;
        if (!token || disposed) return;
        scheduleAfter(STARTUP_DELAY_MS, "login");
        scheduleMonthRefresh(STARTUP_DELAY_MS);
      }
    );
  } catch (err) {
    stopWatch = null;
  }

  if (typeof ctx.dispose === "function") {
    ctx.dispose(function () {
      disposed = true;
      for (let i = 0; i < timers.length; i += 1) {
        clearTimeout(timers[i]);
        clearInterval(timers[i]);
      }
      timers = [];
      try {
        if (typeof stopWatch === "function") stopWatch();
      } catch (err) {
        /* 清理阶段忽略监听器重复释放等错误 */
      }
      try {
        if (typeof disposeEntry === "function") disposeEntry();
      } catch (err) {
        /* 清理阶段忽略入口重复释放等错误 */
      }
    });
  }
}

export function deactivate() {
  /* 定时器和监听由 ctx.dispose 清理 */
}
