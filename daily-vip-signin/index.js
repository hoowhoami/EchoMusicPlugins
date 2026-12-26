/**
 * 每日自动签到领VIP (daily-vip-signin) v1.0.0
 *
 * 做什么：每天自动领取酷狗概念版「每日签到」1 天 VIP，再加上「升级奖励」1 天（可在设置里关掉）。
 * 怎么领：只调用 EchoMusic 宿主已经封装好的酷狗接口 ctx.kugou.user.claimDayVip / upgradeDayVip，
 *        不接触、不保存账号 token；遇到酷狗安全验证（ssaCode / 20028）交给宿主弹窗，不硬闯。
 * 频率：  每天（按北京时间）只自动执行一次；失败最多自动重试 4 次（每 15 分钟检查一次，失败间隔 30 分钟）；
 *        手动点「立即签到」不受次数限制。日期、结果存在插件私有 KV 里，跨天自动重置。
 * 边界：  只做「领取」这一件事，不刷广告、不刷播放量、不多账号；接口返回什么就如实显示什么。
 */

const SETTINGS_KEY = "settings";
const RECORD_KEY = "record";
const HISTORY_KEY = "history";

const HISTORY_LIMIT = 14;
const MAX_AUTO_ATTEMPTS = 4;
const RETRY_INTERVAL_MS = 30 * 60 * 1000;
const TICK_MS = 15 * 60 * 1000;
const CLAIM_UPGRADE_GAP_MS = 2500;
const DELAY_CHOICES = [5, 15, 30, 60];

const DEFAULT_SETTINGS = {
  autoEnabled: true,
  upgradeEnabled: true,
  notify: true,
  showSidebar: true,
  /* 默认 5 秒：要赶在「开机自启管家」静默等待（默认 15 秒 + 3 秒卡片）自动退出之前把两次领取发完 */
  delaySec: 5,
};

/* 酷狗业务错误码里代表「今天已经领过 / 次数用完」的终态，视为已领：
 * 131001 / 130012 = 今日已领取（LSPosed 模块 KugouAutoSignin 适配 5.2.9 实测口径），30002 = 今日次数已用完 */
const ALREADY_CODES = [131001, 130012, 30002];
const ALREADY_RE = /已(经)?(领取|签到|领过|领取过|完成)|已用光|次数已(用完?|领完?|耗尽)|重复(领取|签到)|今日已/;

/* 其它已知业务错误码提示 */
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

/** 北京时间日期 YYYY-MM-DD（跟系统时区无关） */
export function beijingDate(input) {
  const d = input instanceof Date ? input : new Date();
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

export function normalizeSettings(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  let delay = Number(src.delaySec);
  if (!Number.isFinite(delay)) delay = DEFAULT_SETTINGS.delaySec;
  let best = DELAY_CHOICES[0];
  for (let i = 1; i < DELAY_CHOICES.length; i += 1) {
    if (Math.abs(DELAY_CHOICES[i] - delay) < Math.abs(best - delay)) best = DELAY_CHOICES[i];
  }
  return {
    autoEnabled: typeof src.autoEnabled === "boolean" ? src.autoEnabled : DEFAULT_SETTINGS.autoEnabled,
    upgradeEnabled: typeof src.upgradeEnabled === "boolean" ? src.upgradeEnabled : DEFAULT_SETTINGS.upgradeEnabled,
    notify: typeof src.notify === "boolean" ? src.notify : DEFAULT_SETTINGS.notify,
    showSidebar: typeof src.showSidebar === "boolean" ? src.showSidebar : DEFAULT_SETTINGS.showSidebar,
    delaySec: best,
  };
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

/* 每日签到领的是畅听VIP（tvip）；升级奖励成功后当天变为概念VIP（svip） */
function describeStep(step, kind) {
  const grow = kind === "upgrade";
  const vip = grow ? "概念VIP" : "畅听VIP";
  if (!step) return "未执行";
  if (step.state === "ok") return "领取成功（" + vip + " +1 天）";
  if (step.state === "already") return step.code === 30002 ? "今日次数已用完（按已领取处理）" : "今日已领取（" + vip + "）";
  if (step.state === "off") return "未开启";
  if (step.state === "skip") return "签到未完成，未执行";
  return "失败：" + (step.msg || "未知原因");
}

function buildSuccessText(claim, upgrade) {
  const parts = [];
  if (claim && claim.state === "ok") parts.push("签到 +1 天畅听VIP");
  else if (claim && claim.state === "already") parts.push("签到已领（畅听VIP）");
  if (upgrade && upgrade.state === "ok") parts.push("升级 +1 天概念VIP");
  else if (upgrade && upgrade.state === "already") parts.push("升级已领（概念VIP）");
  return "每日签到完成：" + (parts.join("，") || "今日 VIP 已领取");
}

const VIP_TYPE_TEXT = { svip: "概念VIP", tvip: "畅听VIP" };

function formatMonthLabel(month) {
  const m = /^\d{4}-(\d{2})$/.exec(String(month || ""));
  return m ? Number(m[1]) + " 月" : "";
}

export function summarizeMonth(res) {
  let b = res;
  if (typeof b === "string") {
    try { b = JSON.parse(b); } catch (err) { b = {}; }
  }
  if (!b || typeof b !== "object") return { month: "", items: null, total: 0, text: "", error: "" };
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
    /* 接口返回的是全部历史记录（跨月），这里按当月筛选后再展示 */
    const items = [];
    for (let i = 0; i < arr.length; i += 1) {
      const it = arr[i] || {};
      const day = String(it.day || it.date || it.receive_day || "").slice(0, 10);
      if (!day || day.slice(0, 7) !== month) continue;
      const rawType = String(it.vip_type || it.type || "");
      items.push({ day: day, vipType: VIP_TYPE_TEXT[rawType] || rawType || "VIP" });
    }
    items.sort(function (a, c) { return String(c.day).localeCompare(String(a.day)); });
    return { month: month, items: items, total: arr.length, text: "本月已领取 " + items.length + " 天", error: "" };
  }
  const numKeys = ["count", "total", "days", "month_count", "receive_count", "receive_days", "total_days"];
  for (let i = 0; i < numKeys.length; i += 1) {
    const raw = root[numKeys[i]];
    if (raw === undefined || raw === null || raw === "") continue;
    const v = Number(raw);
    if (Number.isFinite(v) && v >= 0) return { month: month, items: null, total: v, text: "本月已领取 " + v + " 天", error: "" };
  }
  return { month: month, items: null, total: 0, text: "", error: "" };
}

/* ---------------- 样式小工具 ---------------- */

const ROW_STYLE = "display:flex;align-items:center;justify-content:space-between;gap:12px;padding:5px 0;";
const LABEL_STYLE = "font-size:13.5px;";
const PILL_BASE = "width:64px;box-sizing:border-box;padding:5px 0;text-align:center;border-radius:8px;font:inherit;font-size:12.5px;cursor:pointer;";
const CARD_STYLE = "border:1px solid rgba(127,127,127,.22);border-radius:14px;padding:14px 16px;background:rgba(127,127,127,.06);";
const MUTED_STYLE = "font-size:12px;line-height:1.7;opacity:.68;";

function pillStyle(active) {
  if (active) {
    return PILL_BASE + "border:1px solid transparent;background:#22c55e;color:#fff;font-weight:600;";
  }
  return PILL_BASE + "border:1px solid rgba(127,127,127,.3);background:transparent;color:inherit;opacity:.85;";
}

function buttonStyle(kind, disabled) {
  let base = "padding:7px 14px;border-radius:9px;font:inherit;font-size:13px;cursor:pointer;border:1px solid rgba(127,127,127,.3);background:transparent;color:inherit;";
  if (kind === "primary") base = "padding:7px 14px;border-radius:9px;font:inherit;font-size:13px;cursor:pointer;border:1px solid transparent;background:#22c55e;color:#fff;font-weight:600;";
  if (disabled) base += "opacity:.5;cursor:not-allowed;";
  return base;
}

/* ---------------- 插件入口 ---------------- */

export function activate(ctx) {
  const vue = ctx.vue || {};
  const h = vue.h;
  const reactive = typeof vue.reactive === "function" ? vue.reactive : function (o) { return o; };

  const state = reactive({
    settings: normalizeSettings(null),
    record: createRecord(beijingDate()),
    history: [],
    month: { loading: false, loaded: false, month: "", items: null, total: 0, text: "", error: "" },
    running: false,
    loggedIn: hasLogin(ctx),
  });

  let disposed = false;
  let runPromise = null;
  let timers = [];
  let stopWatch = null;
  let settingsLoaded = null;

  const notify = function (type, text) {
    try {
      const fn = ctx.toast && ctx.toast[type];
      if (typeof fn === "function") fn(text);
    } catch (err) {
      /* ignore */
    }
  };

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
      /* 存储失败不影响本次结果 */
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
        /* ignore */
      }
    }
  };

  const loadSettings = async function () {
    let saved = null;
    try {
      saved = await ctx.storage.get(SETTINGS_KEY);
    } catch (err) {
      saved = null;
    }
    state.settings = normalizeSettings(saved);
    return state.settings;
  };

  const saveSettings = async function (next) {
    const clean = normalizeSettings(next);
    state.settings = clean;
    try {
      await ctx.storage.set(SETTINGS_KEY, clean);
    } catch (err) {
      /* ignore */
    }
    applySidebarSetting();
    return clean;
  };

  /* 侧边栏「每日签到」入口单独注册/移除，受「显示侧边栏入口」开关控制（页面本身始终保留） */
  let sidebarDisposer = null;
  const applySidebarSetting = function () {
    const want = state.settings.showSidebar !== false;
    try {
      if (want && !sidebarDisposer && ctx.ui && ctx.ui.sidebar && typeof ctx.ui.sidebar.addItem === "function") {
        const disposer = ctx.ui.sidebar.addItem({
          id: "signin-entry",
          title: "每日签到",
          icon: "tabler:calendar-check",
          pageId: "signin",
          section: "plugins",
          sectionTitle: "插件",
          order: 20,
        });
        sidebarDisposer = typeof disposer === "function" ? disposer : null;
      } else if (!want && sidebarDisposer) {
        const disposer = sidebarDisposer;
        sidebarDisposer = null;
        try { disposer(); } catch (err) { /* ignore */ }
      }
    } catch (err) {
      sidebarDisposer = null;
    }
  };

  const refreshMonth = async function () {
    if (state.month.loading) return;
    state.loggedIn = hasLogin(ctx);
    if (!state.loggedIn) {
      state.month.loaded = true;
      state.month.month = "";
      state.month.items = null;
      state.month.total = 0;
      state.month.text = "";
      state.month.error = "未登录";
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
      state.month.text = info.text;
      state.month.error = info.error || "";
    } catch (err) {
      state.month.loaded = true;
      state.month.month = "";
      state.month.items = null;
      state.month.total = 0;
      state.month.text = "";
      state.month.error = String((err && err.message) || err || "查询失败");
    } finally {
      state.month.loading = false;
    }
  };

  const runDaily = function (opts) {
    const options = opts || {};
    const manual = !!options.manual;
    const reason = options.reason || (manual ? "manual" : "auto");
    if (runPromise) return runPromise;

    runPromise = (async function () {
      if (disposed) return { skipped: true };
      await settingsLoaded;
      const settings = state.settings || normalizeSettings(null);
      const today = beijingDate();
      let rec = await readRecord();
      if (!manual && rec.done) return { skipped: true, rec: rec };
      /* 防抖：刚跑过（如启动触发 + 登录监听同时触发）15 秒内不重复请求 */
      if (!manual && rec.date === today && rec.updatedAt && Date.now() - rec.updatedAt < 15000) {
        return { skipped: true, cooldown: true, rec: rec };
      }

      state.loggedIn = hasLogin(ctx);
      if (!state.loggedIn) {
        if (manual) notify("warning", "请先登录后再签到");
        return { skipped: true, notLoggedIn: true, rec: rec };
      }
      if (!manual) {
        if (rec.autoAttempts >= MAX_AUTO_ATTEMPTS) return { skipped: true, exhausted: true, rec: rec };
        rec.autoAttempts += 1;
      }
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
        if (claimOk && settings.upgradeEnabled) {
          await sleep(CLAIM_UPGRADE_GAP_MS);
          const upRes = await invokeWithVerify(ctx, function () { return ctx.kugou.user.upgradeDayVip(); });
          upgradeStep = toStep(upRes);
          rec.upgrade = upgradeStep;
        } else if (!settings.upgradeEnabled) {
          upgradeStep = { state: "off", ok: true, status: 1, code: 0, msg: "未开启", at: Date.now() };
          rec.upgrade = upgradeStep;
        } else {
          upgradeStep = { state: "skip", ok: false, status: null, code: 0, msg: "签到未完成", at: Date.now() };
          rec.upgrade = upgradeStep;
        }

        const upgradeOk = !settings.upgradeEnabled || (upgradeStep && (upgradeStep.state === "ok" || upgradeStep.state === "already"));
        rec.done = claimOk && upgradeOk;
        rec.updatedAt = Date.now();
        await persistRecord(rec);
      } catch (err) {
        rec.updatedAt = Date.now();
        await persistRecord(rec).catch(function () {});
        state.running = false;
        if (manual) notify("danger", "签到出错：" + String((err && err.message) || err));
        return { rec: rec, error: String((err && err.message) || err) };
      } finally {
        state.running = false;
      }

      const freshClaim = !!(claimStep && claimStep.state === "ok");
      const freshUpgrade = !!(upgradeStep && upgradeStep.state === "ok");

      if (rec.done) {
        if (manual) {
          if (freshClaim || freshUpgrade) notify("success", buildSuccessText(claimStep, upgradeStep));
          else notify("info", "今天已经领过了");
        } else if (settings.notify && (freshClaim || freshUpgrade)) {
          notify("success", buildSuccessText(claimStep, upgradeStep));
        }
        if (state.month.loaded) refreshMonth().catch(function () {});
      } else {
        let failText = "";
        if (claimStep && claimStep.state === "fail") failText = "每日签到失败：" + (claimStep.msg || "未知原因");
        else if (upgradeStep && upgradeStep.state === "fail") failText = "签到成功，升级奖励领取失败：" + (upgradeStep.msg || "未知原因");
        if (failText) {
          if (manual) {
            notify("warning", failText);
          } else if (settings.notify && !rec.notifiedFail) {
            rec.notifiedFail = true;
            await persistRecord(rec).catch(function () {});
            notify("warning", failText);
          }
        }
      }
      return { rec: rec, claimStep: claimStep, upgradeStep: upgradeStep };
    })().finally(function () {
      runPromise = null;
    });
    return runPromise;
  };

  /* ---------------- 开关控件（宿主 Switch 优先，没有就用自绘开关） ---------------- */

  let SwitchComp = null;
  try {
    if (typeof vue.defineAsyncComponent === "function" && ctx.ui && ctx.ui.components && ctx.ui.components.Switch) {
      SwitchComp = vue.defineAsyncComponent(ctx.ui.components.Switch);
    }
  } catch (err) {
    SwitchComp = null;
  }

  const setSetting = function (key, value) {
    const next = Object.assign({}, state.settings);
    next[key] = value;
    return saveSettings(next);
  };

  const renderToggle = function (key) {
    const checked = state.settings[key] === true;
    if (SwitchComp) {
      return h(SwitchComp, {
        modelValue: checked,
        "onUpdate:modelValue": function (v) { setSetting(key, !!v); },
      });
    }
    /* 兜底：不依赖任何宿主组件和原生 checkbox 的自绘开关 */
    return h("button", {
      type: "button",
      role: "switch",
      "aria-checked": checked ? "true" : "false",
      style: "position:relative;width:42px;height:24px;flex:0 0 auto;border-radius:999px;border:1px solid " +
        (checked ? "transparent" : "rgba(127,127,127,.4)") + ";background:" +
        (checked ? "#22c55e" : "rgba(127,127,127,.28)") + ";cursor:pointer;padding:0;",
      onClick: function () { setSetting(key, !checked); },
    }, [
      h("span", {
        style: "position:absolute;top:3px;left:" + (checked ? "21px" : "3px") +
          ";width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.25);pointer-events:none;",
      }),
    ]);
  };

  const delayPills = function () {
    return DELAY_CHOICES.map(function (sec) {
      const active = state.settings.delaySec === sec;
      return h("button", {
        type: "button",
        role: "radio",
        "aria-checked": active ? "true" : "false",
        "aria-label": "启动后延迟 " + sec + " 秒",
        style: pillStyle(active),
        onClick: function () {
          if (state.settings.delaySec !== sec) setSetting("delaySec", sec);
        },
      }, sec + " 秒");
    });
  };

  const settingRows = function () {
    const rows = [];
    const bools = [
      ["autoEnabled", "启动后自动签到", "每天按北京时间自动领一次"],
      ["upgradeEnabled", "同时领取升级奖励", "签到成功后再领 1 天升级 VIP"],
      ["notify", "领取结果通知", "自动签到时用 Toast 提示成功或失败"],
      ["showSidebar", "显示侧边栏入口", "关闭后侧边栏隐藏「每日签到」，随时可在这里重新打开"],
    ];
    for (let i = 0; i < bools.length; i += 1) {
      rows.push(h("div", { style: ROW_STYLE }, [
        h("span", { style: "display:flex;flex-direction:column;gap:2px;" }, [
          h("span", { style: LABEL_STYLE }, bools[i][1]),
          h("span", { style: "font-size:11.5px;opacity:.55;line-height:1.5;" }, bools[i][2]),
        ]),
        renderToggle(bools[i][0]),
      ]));
    }
    rows.push(h("div", { style: ROW_STYLE }, [
      h("span", { style: "display:flex;flex-direction:column;gap:2px;" }, [
        h("span", { style: LABEL_STYLE }, "启动后延迟签到"),
        h("span", { style: "font-size:11.5px;opacity:.55;line-height:1.5;" }, "等登录态和设备信息就绪再发请求，下次启动生效"),
      ]),
      h("div", { role: "radiogroup", "aria-label": "启动后延迟", style: "display:flex;gap:6px;flex:0 0 auto;" }, delayPills()),
    ]));
    return rows;
  };

  /* ---------------- 定时：启动后延迟 + 跨天/失败重试巡检 + 登录后补签 ---------------- */

  const scheduleAfter = function (delayMs, reason) {
    const t = setTimeout(function () {
      if (disposed) return;
      settingsLoaded.then(function () {
        if (!disposed && state.settings.autoEnabled) runDaily({ reason: reason }).catch(function () {});
      });
    }, delayMs);
    timers.push(t);
  };

  const tick = function () {
    settingsLoaded.then(async function () {
      if (disposed || !state.settings.autoEnabled) return;
      state.loggedIn = hasLogin(ctx);
      const today = beijingDate();
      const rec = await readRecord();
      state.record = rec;
      if (rec.done) return;
      if (rec.date === today) {
        if (rec.autoAttempts >= MAX_AUTO_ATTEMPTS) return;
        if (rec.updatedAt && Date.now() - rec.updatedAt < RETRY_INTERVAL_MS) return;
      }
      if (!state.loggedIn) return;
      runDaily({ reason: "tick" }).catch(function () {});
    }).catch(function () {});
  };

  settingsLoaded = loadSettings();
  settingsLoaded.then(function () {
    if (disposed) return;
    applySidebarSetting();
    loadRecord().catch(function () {});
    scheduleAfter(Math.max(3, Number(state.settings.delaySec) || 15) * 1000, "startup");
    timers.push(setInterval(tick, TICK_MS));
  }).catch(function () {});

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
        scheduleAfter(5000, "login");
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
      if (sidebarDisposer) {
        const disposer = sidebarDisposer;
        sidebarDisposer = null;
        try { disposer(); } catch (err) { /* ignore */ }
      }
      try {
        if (typeof stopWatch === "function") stopWatch();
      } catch (err) {
        /* ignore */
      }
    });
  }

  /* ---------------- 独立页面：每日签到 ---------------- */

  if (ctx.ui && typeof ctx.ui.addPage === "function" && typeof vue.defineComponent === "function") {
    const Page = vue.defineComponent({
      name: "DailyVipSigninPage",
      setup() {
        let uiTimer = null;
        if (typeof vue.onMounted === "function") {
          vue.onMounted(function () {
            state.loggedIn = hasLogin(ctx);
            loadRecord().catch(function () {});
            if (state.loggedIn) refreshMonth().catch(function () {});
            uiTimer = setInterval(function () {
              state.loggedIn = hasLogin(ctx);
              if (state.record.date !== beijingDate()) loadRecord().catch(function () {});
            }, 5000);
          });
        }
        if (typeof vue.onUnmounted === "function") {
          vue.onUnmounted(function () {
            if (uiTimer) clearInterval(uiTimer);
          });
        }

        const infoRow = function (label, value) {
          return h("div", { style: "display:flex;gap:10px;font-size:13px;line-height:1.9;" }, [
            h("span", { style: "min-width:72px;opacity:.6;" }, label),
            h("span", {}, value),
          ]);
        };

        return function () {
          const today = beijingDate();
          const rec = state.record || createRecord(today);
          const claimText = describeStep(rec.claim, "claim");
          const upgradeText = state.settings.upgradeEnabled ? describeStep(rec.upgrade, "upgrade") : "未开启（设置里可打开）";
          const doneToday = rec.date === today && rec.done;
          let statusText;
          if (!state.loggedIn) statusText = "未登录（登录后会自动签到）";
          else if (state.running) statusText = "正在签到…";
          else if (doneToday) statusText = "今日已完成";
          else if (rec.date === today && (rec.claim || rec.upgrade)) statusText = "今日未完成，可点「立即签到」重试";
          else statusText = "今日尚未签到";

          let monthText;
          if (!state.loggedIn) monthText = "登录后可查询";
          else if (state.month.loading) monthText = "查询中…";
          else if (state.month.error) monthText = "查询失败：" + state.month.error;
          else if (state.month.text) monthText = state.month.text;
          else monthText = "点「刷新」查询本月领取记录";

          return h("div", { style: "padding:22px 26px;max-width:760px;display:flex;flex-direction:column;gap:14px;" }, [
            h("div", {}, [
              h("h2", { style: "margin:0;font-size:20px;font-weight:700;" }, "每日签到领 VIP"),
              h("p", { style: "margin:6px 0 0;font-size:12.5px;opacity:.62;line-height:1.7;" },
                "每天自动领取酷狗概念版「每日签到」1 天 VIP 与升级奖励（当日有效）。接口来自酷狗概念版官方活动，遇安全验证会弹出 EchoMusic 的验证窗口。"),
            ]),
            h("div", { style: CARD_STYLE + "display:flex;flex-direction:column;gap:2px;" }, [
              infoRow("今日日期", today + "（北京时间）"),
              infoRow("登录状态", state.loggedIn ? "已登录" : "未登录"),
              infoRow("当前状态", statusText),
              infoRow("每日签到", claimText + (rec.claim && rec.claim.at ? "　· " + timeText(rec.claim.at) : "")),
              infoRow("升级奖励", upgradeText + (rec.upgrade && rec.upgrade.at ? "　· " + timeText(rec.upgrade.at) : "")),
              infoRow("本月记录", monthText),
            ]),
            h("div", { style: "display:flex;gap:10px;flex-wrap:wrap;" }, [
              h("button", {
                type: "button",
                style: buttonStyle("primary", state.running || !state.loggedIn),
                disabled: state.running || !state.loggedIn,
                onClick: function () {
                  if (state.running) return;
                  runDaily({ manual: true, reason: "manual" }).catch(function () {});
                },
              }, state.running ? "正在签到…" : "立即签到"),
              h("button", {
                type: "button",
                style: buttonStyle("ghost", state.month.loading),
                disabled: state.month.loading,
                onClick: function () {
                  loadRecord().catch(function () {});
                  refreshMonth().catch(function () {});
                },
              }, state.month.loading ? "刷新中…" : "刷新"),
            ]),
            (state.month.loaded && state.month.items)
              ? h("div", { style: CARD_STYLE + "display:flex;flex-direction:column;gap:4px;" }, [
                  h("div", { style: "font-size:13px;font-weight:600;margin-bottom:2px;" },
                    "本月领取记录" + (state.month.month ? "（" + formatMonthLabel(state.month.month) + "）" : "") + " · 共 " + state.month.items.length + " 天"),
                  state.month.items.length
                    ? h("div", { style: MUTED_STYLE + "display:flex;flex-direction:column;gap:2px;" }, state.month.items.map(function (it) {
                        return h("div", { style: "display:flex;justify-content:space-between;gap:12px;" }, [
                          h("span", {}, it.day),
                          h("span", {}, it.vipType),
                        ]);
                      }))
                    : h("div", { style: MUTED_STYLE }, "本月暂无领取记录"),
                ])
              : null,
            (state.history && state.history.length)
              ? h("div", { style: CARD_STYLE + "display:flex;flex-direction:column;gap:4px;" }, [
                  h("div", { style: "font-size:13px;font-weight:600;margin-bottom:2px;" }, "最近领取记录"),
                  h("div", { style: MUTED_STYLE }, state.history.slice(0, 7).map(function (item) {
                    const c = item.claim === "ok" ? "签到 +1 天（畅听VIP）" : item.claim === "already" ? "签到已领（畅听VIP）" : "签到失败";
                    const u = item.upgrade === "off" ? "未开升级" : item.upgrade === "ok" ? "升级 +1 天（概念VIP）" : item.upgrade === "already" ? "升级已领（概念VIP）" : item.upgrade === "skip" ? "" : "升级失败";
                    return h("div", {}, item.date + "　" + [c, u].filter(Boolean).join(" · "));
                  })),
                ])
              : null,
            h("p", { style: MUTED_STYLE + "margin:0;" },
              "说明：每天按北京时间只自动执行一次，失败时每 30 分钟自动重试，最多自动重试 4 次；手动「立即签到」不受次数限制。插件不保存账号密码或 token，也不刷广告、不刷播放量。"),
          ]);
        };
      },
    });

    try {
      ctx.ui.addPage({
        id: "signin",
        title: "每日签到",
        icon: "tabler:calendar-check",
        component: Page,
      });
      /* 侧边栏入口统一等设置加载完成后再注册（见 settingsLoaded.then），避免先按默认值显示再被关掉 */
    } catch (err) {
      /* 页面注册失败不影响后台自动签到 */
    }
  }

  /* ---------------- 插件管理页里的设置 ---------------- */

  if (ctx.ui && ctx.ui.settings && typeof ctx.ui.settings.define === "function" && typeof vue.defineComponent === "function") {
    const SettingsPanel = vue.defineComponent({
      name: "DailyVipSigninSettings",
      setup() {
        loadRecord().then(function () {
          state.loggedIn = hasLogin(ctx);
        }).catch(function () {});

        const statusLine = function () {
          const rec = state.record || createRecord(beijingDate());
          const today = beijingDate();
          let text;
          if (!state.loggedIn) text = "未登录（登录后会自动签到）";
          else if (state.running) text = "正在签到…";
          else if (rec.date === today && rec.done) {
            const claimDone = rec.claim && rec.claim.ok;
            const upgradeDone = state.settings.upgradeEnabled && rec.upgrade && (rec.upgrade.state === "ok" || rec.upgrade.state === "already");
            const finalVip = claimDone ? (upgradeDone ? "今日到账：概念VIP（签到畅听VIP已升级）" : "今日到账：畅听VIP") : "";
            text = "今日已完成：每日签到 " + describeStep(rec.claim, "claim") + "；升级奖励 " +
              (state.settings.upgradeEnabled ? describeStep(rec.upgrade, "upgrade") : "未开启") +
              (finalVip ? "；" + finalVip : "");
          }
          else if (rec.date === today && (rec.claim || rec.upgrade)) text = "今日未完成：每日签到 " + (rec.claim ? describeStep(rec.claim, "claim") : "未执行") + "；升级奖励 " + (rec.upgrade ? describeStep(rec.upgrade, "upgrade") : "未执行");
          else text = "今日尚未签到";
          return h("div", { style: MUTED_STYLE }, text);
        };

        return function () {
          return h("div", { style: "display:flex;flex-direction:column;gap:6px;" }, [
            ...settingRows(),
            h("div", { style: "height:1px;background:rgba(127,127,127,.18);margin:4px 0;" }),
            statusLine(),
            h("div", { style: "display:flex;gap:8px;flex-wrap:wrap;padding-top:2px;" }, [
              h("button", {
                type: "button",
                style: buttonStyle("primary", state.running),
                disabled: state.running,
                onClick: function () { runDaily({ manual: true, reason: "manual" }).catch(function () {}); },
              }, state.running ? "正在签到…" : "立即签到"),
              h("button", {
                type: "button",
                style: buttonStyle("ghost", false),
                onClick: function () {
                  const fresh = createRecord(beijingDate());
                  ctx.storage.set(RECORD_KEY, fresh).then(function () {
                    state.record = fresh;
                    notify("info", "今日签到记录已重置，可重新签到");
                  }).catch(function () {});
                },
              }, "重置今日记录"),
            ]),
          ]);
        };
      },
    });

    try {
      ctx.ui.settings.define({
        title: "每日自动签到领VIP",
        description: "每天自动领取酷狗概念版「每日签到」1 天 VIP 与升级奖励，每天只执行一次；遇到安全验证由 EchoMusic 弹窗处理。接口为酷狗概念版活动接口，活动规则或接口调整后可能失效。",
        component: SettingsPanel,
      });
    } catch (err) {
      /* ignore */
    }
  }
}

export function deactivate() {
  /* 定时器和监听由 ctx.dispose 清理 */
}