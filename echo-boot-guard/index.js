/**
 * 开机自启管家 (echo-boot-guard) v1.10.0
 *
 * v1.10.0：配合「每日自动签到领VIP」（daily-vip-signin）——准备退出前先确认它今天的记录已完成（done=true）；
 *         没装 / 停用 / 关掉自动签到就不等待；还没完成就继续等，等到启动窗口截止就今天不自动退出，避免提前退出漏领升级奖励。
 * v1.9.0：优先按客户端的 --autostart 标记判断是不是开机自启（手动打开绝不误判，开机后很久才拉起也能认出）；
 *         旧客户端仍退回开机时长窗口。退出前静默等待改为 5/15/30/60 秒，默认 30 秒。
 * 开机自启后：本周期已经签到过、而且用户没在听歌，就安静地退出应用，把内存让出来。
 * 退出之前先静默等一会儿，再弹一张小卡片，卡片上能点「保留」——不想退就点一下。
 *
 * v1.8.0：启用插件时替用户打开「开机自启动」与「启动时最小化到托盘」（只做一次，之后尊重用户自己的选择）；
 *         启动窗口到点即止——签到记录要是出现得比窗口还晚，就不再动作。
 * v1.7.0：新老客户端通吃 —— 有开机时长接口就按系统开机时间判断，没有就退回按应用运行时长判断。
 * v1.6.0：改用系统真实开机时长判断“是不是开机自启”，不再看应用自己跑了多久。
 * v1.5.0：去掉总开关；三个时间各给四档（30 秒/1/5/10 分钟、15/30/60/90 秒、3/5/10/15 秒）；播放检查间隔不再出现在设置里。
 * v1.4.0：四个时间改成可直接填写的输入框，超出范围自动夹回。
 * v1.3.0：几个时间都能在设置里改（启动窗口 / 安静等待 / 卡片停留 / 检查间隔）。
 * v1.2.0：加了「启动窗口」，只有应用启动后的头几分钟才介入，重载插件、长时间使用都不会被关。
 * v1.1.0：签到判定 —— 期次 id 变了，或 id 没变但记录的那一周就是本周，都算本期已签。
 *
 * 读不到签到记录就不动作；读到的风险只是"不签到"，绝不误关。
 * 每天最多自动退出一次（记录 quitDate）。
 */

const TRACE_KEY = "plugin:auto-team-vip:lastPeriodId";
const DAILY_PLUGIN_ID = "daily-vip-signin";
const ENABLED_KEY = "plugins:enabled";
const DAILY_SETTINGS_KEY = "plugin:daily-vip-signin:settings";
const DAILY_RECORD_KEY = "plugin:daily-vip-signin:record";
const REC_KEY = "record";
const SETTINGS_KEY = "settings";
const AUTOSTART_SEEDED_KEY = "autostartSeeded";
const WEEK_FIRST_DAY = 3; // 周三

/* 默认值（毫秒/秒都在这里集中） */
const BOOT_WINDOW_DEFAULT_MS = 5 * 60 * 1000;
const QUIET_DEFAULT_MS = 30 * 1000;
const PROMPT_DEFAULT_SEC = 15;
const POLL_DEFAULT_MS = 15 * 1000;

/** 三个时间项各自的档位（秒）；存进来的值不在档位里就落到最近的一档 */
export const OPTIONS = {
  bootWindowSec: [30, 60, 300, 600],
  quietSec: [5, 15, 30, 60],
  promptSec: [3, 5, 10, 15],
};

export const DEFAULT_SETTINGS = {
  bootWindowSec: 300,
  quietSec: 30,
  promptSec: 15,
  pollSec: 15,
};

let uptimeOverride = null;

export function __setUptime(value) {
  uptimeOverride = typeof value === "number" ? value : null;
}

export function uptimeMs() {
  if (uptimeOverride !== null) return uptimeOverride;
  try {
    if (typeof performance !== "undefined" && typeof performance.now === "function") return performance.now();
  } catch (err) {
    /* ignore */
  }
  return 0;
}

/** 把存下来的设置洗干净：缺的补默认，坏的改默认，越界的夹回范围 */
export function normalizeSettings(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const out = {};
  const keys = Object.keys(OPTIONS);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    const list = OPTIONS[key];
    let n = Number(src[key]);
    if (!Number.isFinite(n)) n = DEFAULT_SETTINGS[key];
    let best = list[0];
    for (let j = 1; j < list.length; j += 1) {
      if (Math.abs(list[j] - n) < Math.abs(best - n)) best = list[j];
    }
    out[key] = best;
  }
  /* 播放状态检查间隔不在设置界面里，固定 15 秒 */
  let poll = Number(src.pollSec);
  if (!Number.isFinite(poll)) poll = DEFAULT_SETTINGS.pollSec;
  out.pollSec = Math.min(120, Math.max(3, Math.round(poll)));
  return out;
}

export function inBootWindow(bootWindowMs) {
  const win = typeof bootWindowMs === "number" ? bootWindowMs : BOOT_WINDOW_DEFAULT_MS;
  return uptimeMs() <= win;
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function dateKey(d) {
  return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
}

/** 本周三（零点起算），例如 2026-11-11 */
export function weekKey(date) {
  const d = date instanceof Date ? date : new Date();
  const back = (d.getDay() - WEEK_FIRST_DAY + 7) % 7;
  return dateKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - back));
}

/** 今天，例如 2026-11-14 */
export function todayKey(date) {
  const d = date instanceof Date ? date : new Date();
  return dateKey(d);
}

/** 把 KV 值（"306" / 306 / {value:"306"}）统一成期次 id */
export function toId(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return String(value);
  if (typeof value === "object") {
    const keys = ["value", "periodId", "period_id", "id"];
    for (let i = 0; i < keys.length; i += 1) {
      const v = value[keys[i]];
      if (v !== null && v !== undefined && typeof v !== "object") return String(v).trim();
    }
  }
  return "";
}

export function isSignedThisPeriod(traceId, rec, wk) {
  if (!traceId) return false;
  if (!rec || !rec.id) return false;
  if (traceId !== rec.id) return true;
  return rec.week === wk;
}

/** 纯决策：什么时候该退、什么时候别动 */
export function decide(state) {
  const win = typeof state.bootWindowMs === "number" ? state.bootWindowMs : BOOT_WINDOW_DEFAULT_MS;
  if (state.autoStarted === false) {
    /* 新客户端明确说这是手动打开（进程参数里没有 --autostart）：一律不碰 */
    return "skip-manual";
  }
  if (state.autoStarted !== true) {
    if (state.bootUptimeSec === null || state.bootUptimeSec === undefined) {
      /* 老版本客户端（没有 system:get-boot-info）：退回按应用自身运行时长判断 */
      if (!(state.uptime <= win)) return "skip-uptime";
    } else if (!(state.bootUptimeSec * 1000 <= win)) {
      /* 有新接口但没有自启标记：只有“开机后不久就启动”才算开机自启，白天手动打开的应用一律不碰 */
      return "skip-manual";
    }
  }
  if (state.quitDate && state.quitDate === state.today) return "skip-done";
  if (!state.traceId) return "wait";
  const signed = isSignedThisPeriod(state.traceId, { id: state.recId || "", week: state.recWeek || "" }, state.week);
  if (!signed) return "wait";
  if (state.playing) return "wait";
  return "quit";
}

function electronApi(ctx) {
  try {
    if (typeof window !== "undefined" && window.electron) return window.electron;
  } catch (err) {
    /* ignore */
  }
  return ctx && ctx.electron ? ctx.electron : null;
}

/**
 * 读本次启动的判定信息：开机时长（秒）与是否由自启动项拉起。
 * 老版本客户端没有 autoStartArgSupported / autoStarted 字段时，autoStarted 返回 null（退回开机时长窗口判断）。
 */
export async function readLaunchInfo(ctx) {
  const api = electronApi(ctx);
  const sys = api && api.system ? api.system : null;
  if (!sys || typeof sys.getBootInfo !== "function") return { bootUptimeSec: null, autoStarted: null };
  try {
    const info = await sys.getBootInfo();
    const sec = Number(info && info.uptimeSec);
    const bootUptimeSec = Number.isFinite(sec) ? sec : null;
    const hasFlag = info && info.autoStartArgSupported === true && typeof info.autoStarted === "boolean";
    return { bootUptimeSec: bootUptimeSec, autoStarted: hasFlag ? info.autoStarted : null };
  } catch (err) {
    return { bootUptimeSec: null, autoStarted: null };
  }
}

/** 读系统开机时长（秒）；老版本客户端没有这个接口，返回 null */
export async function readBootInfo(ctx) {
  return (await readLaunchInfo(ctx)).bootUptimeSec;
}

async function readKvValue(ctx, key) {
  const api = electronApi(ctx);
  const store = api && api.storage ? api.storage : null;
  if (!store || typeof store.getKv !== "function") return undefined;
  try {
    return await store.getKv(key);
  } catch (err) {
    return undefined;
  }
}

async function readTraceId(ctx) {
  return toId(await readKvValue(ctx, TRACE_KEY));
}

/** 今天（北京时间）的日期键 YYYY-MM-DD，与「每日自动签到领VIP」的记录日期口径一致 */
export function beijingDateKey(date) {
  const d = date instanceof Date ? date : new Date();
  try {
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

/**
 * 「每日自动签到领VIP」今天是否还没完成、需要管家等它：
 * - 插件没启用 / 读不到启用表 → 不等待（保持原有行为）；
 * - 用户关了它的「启动后自动签到」→ 不等待；
 * - 今天（北京时间）记录已经是 done=true → 已完成，不用等；
 * - 其它情况（还没跑、跑失败等重试、记录是昨天的）→ 继续等。
 */
export function isDailySigninPending(input) {
  const s = input || {};
  if (s.enabled !== true) return false;
  if (s.settings && typeof s.settings === "object" && s.settings.autoEnabled === false) return false;
  if (s.record && typeof s.record === "object" && s.record.date === s.today && s.record.done === true) return false;
  return true;
}

async function readDailyState(ctx, today) {
  const enabledMap = await readKvValue(ctx, ENABLED_KEY);
  const enabled = !!(enabledMap && typeof enabledMap === "object" && enabledMap[DAILY_PLUGIN_ID] === true);
  if (!enabled) return { enabled: false, pending: false };
  const settings = await readKvValue(ctx, DAILY_SETTINGS_KEY);
  const record = await readKvValue(ctx, DAILY_RECORD_KEY);
  return { enabled: true, pending: isDailySigninPending({ enabled: true, settings: settings, record: record, today: today }) };
}

function quitApp(ctx) {
  const api = electronApi(ctx);
  const senders = [];
  if (api && api.ipcRenderer) senders.push(api.ipcRenderer);
  try {
    if (typeof window !== "undefined" && window.electron && window.electron.ipcRenderer) {
      senders.push(window.electron.ipcRenderer);
    }
  } catch (err) {
    /* ignore */
  }
  for (let i = 0; i < senders.length; i += 1) {
    try {
      senders[i].send("quit-app");
      return true;
    } catch (err) {
      /* next */
    }
  }
  return false;
}

export function isPlayingNow(ctx) {
  try {
    const p = ctx && ctx.player ? ctx.player : null;
    if (!p) return false;
    const v = p.isPlaying;
    if (v && typeof v === "object" && "value" in v) return Boolean(v.value);
    return Boolean(v);
  } catch (err) {
    return false;
  }
}

/* ---------------- 退出前的小卡片 ---------------- */

function showPrompt(seconds, onKeep, onQuit) {
  if (typeof document === "undefined" || !document.body) {
    setTimeout(onQuit, seconds * 1000);
    return { close: function () {} };
  }

  const card = document.createElement("div");
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", "开机自启管家");
  card.style.cssText = [
    "position:fixed", "right:24px", "bottom:24px", "z-index:2147483000",
    "width:308px", "box-sizing:border-box", "padding:16px",
    "border-radius:14px", "background:rgba(28,28,30,.94)", "color:#fff",
    "box-shadow:0 12px 36px rgba(0,0,0,.4)", "backdrop-filter:blur(12px)",
    "font:13px/1.5 system-ui,-apple-system,Segoe UI,sans-serif",
    "display:flex", "flex-direction:column", "gap:10px",
  ].join(";");

  const title = document.createElement("div");
  title.textContent = "本周期已签到";
  title.style.cssText = "font-weight:600;font-size:14px;";

  const body = document.createElement("div");
  body.style.cssText = "opacity:.75;font-size:12.5px;";
  body.textContent = "还有 " + seconds + " 秒自动退出应用。";

  const row = document.createElement("div");
  row.style.cssText = "display:flex;gap:8px;justify-content:flex-end;margin-top:2px;";

  const keep = document.createElement("button");
  keep.type = "button";
  keep.textContent = "保留";
  keep.style.cssText = "padding:7px 14px;border-radius:9px;border:0;cursor:pointer;" +
    "background:#22c55e;color:#fff;font:inherit;font-weight:600;";

  const now = document.createElement("button");
  now.type = "button";
  now.textContent = "立即退出";
  now.style.cssText = "padding:7px 14px;border-radius:9px;cursor:pointer;font:inherit;" +
    "border:1px solid rgba(255,255,255,.22);background:transparent;color:inherit;";

  row.appendChild(now);
  row.appendChild(keep);
  card.appendChild(title);
  card.appendChild(body);
  card.appendChild(row);
  document.body.appendChild(card);

  let left = seconds;
  const tick = setInterval(function () {
    left -= 1;
    body.textContent = "还有 " + Math.max(0, left) + " 秒自动退出应用。";
    if (left <= 0) {
      done();
      onQuit();
    }
  }, 1000);

  function done() {
    clearInterval(tick);
    if (card.parentNode) card.parentNode.removeChild(card);
  }

  keep.addEventListener("click", function () { done(); onKeep(); });
  now.addEventListener("click", function () { done(); onQuit(); });

  return { close: done };
}

/* ---------------- 主流程 ---------------- */

async function loadSettings(ctx) {
  let saved = null;
  try {
    saved = await ctx.storage.get(SETTINGS_KEY);
  } catch (err) {
    saved = null;
  }
  return normalizeSettings(saved);
}

/** 给设置页用：立刻读一次当前状态，不做任何动作 */
export async function inspect(ctx) {
  const settings = await loadSettings(ctx);
  const stored = (await ctx.storage.get(REC_KEY)) || {};
  const traceId = await readTraceId(ctx);
  const wk = weekKey();
  const signed = isSignedThisPeriod(traceId, { id: stored.id || "", week: stored.week || "" }, wk);
  const launch = await readLaunchInfo(ctx);
  const bootUptimeSec = launch.bootUptimeSec;
  const autoStarted = launch.autoStarted;
  const autostart = autoStarted !== null
    ? autoStarted
    : bootUptimeSec !== null && bootUptimeSec * 1000 <= settings.bootWindowSec * 1000;
  const daily = await readDailyState(ctx, beijingDateKey());
  return {
    settings: settings,
    traceId: traceId,
    week: wk,
    recId: stored.id || "",
    recWeek: stored.week || "",
    quitDate: stored.quitDate || "",
    signed: signed,
    dailyEnabled: daily.enabled,
    dailyPending: daily.pending,
    bootUptimeSec: bootUptimeSec,
    autoStarted: autoStarted,
    autostart: autostart,
    legacy: bootUptimeSec === null,
    uptimeMs: uptimeMs(),
    inWindow: inBootWindow(settings.bootWindowSec * 1000),
  };
}

/**
 * 算出「这次启动还能管到什么时候」：激活时刻 + 启动窗口剩下多久 + 安静等待 + 倒计时。
 * 过了这个时刻一律不再动作，免得签到记录晚出现时，开机几小时后才把应用关掉。
 * 老版本客户端没有开机时长接口，就用应用自身运行时长凑出同一个截止点。
 * 新版客户端带 --autostart 标记时：自启动项拉起的按应用启动后的窗口算（登录项可能比开机晚很久）；
 * 标记明确是手动打开（autoStarted === false）的直接返回过去时刻，不再动作。
 */
export function resolveDeadline(input) {
  const now = Number(input && input.now) || 0;
  const win = typeof input.bootWindowMs === "number" ? input.bootWindowMs : BOOT_WINDOW_DEFAULT_MS;
  const quietMs = typeof input.quietMs === "number" ? input.quietMs : QUIET_DEFAULT_MS;
  const promptSec = typeof input.promptSec === "number" ? input.promptSec : PROMPT_DEFAULT_SEC;
  const autoStarted = input && typeof input.autoStarted === "boolean" ? input.autoStarted : null;
  if (autoStarted === false) return now - 1;
  const rawBoot = input.bootUptimeSec === null || input.bootUptimeSec === undefined ? null : Number(input.bootUptimeSec);
  const bootUptimeSec = rawBoot !== null && Number.isFinite(rawBoot) ? rawBoot : null;
  const left = autoStarted === true || bootUptimeSec === null
    ? win - (Number(input.uptime) || 0)
    : win - bootUptimeSec * 1000;
  return now + left + quietMs + promptSec * 1000;
}

async function bootstrap(ctx) {
  const settings = await loadSettings(ctx);

  const bootWindowMs = settings.bootWindowSec * 1000;
  const quietMs = settings.quietSec * 1000;
  const promptSec = settings.promptSec;
  const pollMs = settings.pollSec * 1000;

  const launch = await readLaunchInfo(ctx);
  const bootUptimeSec = launch.bootUptimeSec;
  const autoStarted = launch.autoStarted;

  const stored = (await ctx.storage.get(REC_KEY)) || {};
  const today = todayKey();
  if (stored.quitDate === today) return;

  /* 算不算「开机自启」只由 decide 一处判定，这里只负责这个判定能管多久，到点收摊。 */
  const deadlineAt = resolveDeadline({
    now: Date.now(),
    uptime: uptimeMs(),
    bootUptimeSec: bootUptimeSec,
    autoStarted: autoStarted,
    bootWindowMs: bootWindowMs,
    quietMs: quietMs,
    promptSec: promptSec,
  });
  const expired = function () { return Date.now() > deadlineAt; };
  if (expired()) return;

  const wk = weekKey();
  let rec = { id: stored.id || "", week: stored.week || "" };
  let timer = null;
  let quietTimer = null;
  let stopped = false;
  let pending = false;

  const stop = function () {
    stopped = true;
    pending = false;
    if (timer !== null) { clearInterval(timer); timer = null; }
    if (quietTimer !== null) { clearTimeout(quietTimer); quietTimer = null; }
  };
  /* 只登记一次：stop 自己会清掉所有计时器，重试时不必再塞新的清理函数 */
  if (typeof ctx.dispose === "function") ctx.dispose(stop);

  const kill = function () {
    stop();
    ctx.storage.set(REC_KEY, { id: rec.id, week: rec.week, quitDate: today }).catch(function () {}).then(function () {
      quitApp(ctx);
    });
  };

  const arm = function () {
    if (pending || stopped) return;
    if (expired()) { stop(); return; }
    pending = true;
    quietTimer = setTimeout(function () {
      quietTimer = null;
      if (stopped) return;
      if (expired()) { stop(); return; }
      if (isPlayingNow(ctx)) { pending = false; return; }
      showPrompt(promptSec, function () {
        ctx.storage.set(REC_KEY, { id: rec.id, week: rec.week, quitDate: today }).catch(function () {}).then(function () {
          try { ctx.toast.info("好的，今天不再自动退出"); } catch (e) {}
        });
        stop();
      }, kill);
    }, quietMs);
  };

  const check = async function () {
    if (stopped || pending) return;
    if (expired()) { stop(); return; }
    let traceId = "";
    try {
      traceId = await readTraceId(ctx);
    } catch (err) {
      traceId = "";
    }
    if (traceId && (traceId !== rec.id || wk !== rec.week)) {
      rec = { id: traceId, week: wk };
      await ctx.storage.set(REC_KEY, { id: rec.id, week: rec.week, quitDate: stored.quitDate || "" }).catch(function () {});
    }
    const verdict = decide({
      uptime: uptimeMs(),
      bootUptimeSec: bootUptimeSec,
      autoStarted: autoStarted,
      bootWindowMs: bootWindowMs,
      quitDate: stored.quitDate || "",
      today: today,
      traceId: traceId,
      recId: rec.id,
      recWeek: rec.week,
      week: wk,
      playing: isPlayingNow(ctx),
    });
    if (verdict === "quit") {
      /* 等「每日自动签到领VIP」把今天的两笔都领完再开始静默倒计时，避免退出太早只领了畅听VIP、漏掉升级的概念VIP */
      const daily = await readDailyState(ctx, beijingDateKey());
      if (!daily.pending) arm();
    } else if (verdict === "skip-manual" || verdict === "skip-uptime" || verdict === "skip-done") stop();
  };

  await check();
  if (!stopped && !pending && !expired()) timer = setInterval(check, pollMs);
}

/* ---------------- 设置页 ---------------- */

const ROW_STYLE = "display:flex;align-items:center;justify-content:space-between;gap:12px;padding:5px 0;";
const LABEL_STYLE = "font-size:13.5px;";

/** 三个时间项，每项四档（存储仍用秒） */
const OPTION_ROWS = [
  { key: "bootWindowSec", label: "开机后多久内算自启", choices: [[30, "30 秒"], [60, "1 分钟"], [300, "5 分钟"], [600, "10 分钟"]] },
  { key: "quietSec", label: "退出前静默等待", choices: [[5, "5 秒"], [15, "15 秒"], [30, "30 秒"], [60, "60 秒"]] },
  { key: "promptSec", label: "退出倒计时", choices: [[3, "3 秒"], [5, "5 秒"], [10, "10 秒"], [15, "15 秒"]] },
];

/* 四档按钮等宽，三行上下对齐 */
const PILL_BASE = "width:64px;box-sizing:border-box;padding:5px 0;text-align:center;" +
  "border-radius:8px;font:inherit;font-size:12.5px;cursor:pointer;";

function segStyle(active) {
  if (active) {
    return PILL_BASE + "border:1px solid transparent;background:#22c55e;color:#fff;font-weight:600;";
  }
  return PILL_BASE + "border:1px solid rgba(127,127,127,.3);background:transparent;color:inherit;opacity:.85;";
}

function mountSettings(ctx) {
  const ui = ctx.ui;
  const vue = ctx.vue || {};
  if (!ui || !ui.settings || typeof ui.settings.define !== "function") return;
  if (typeof vue.defineComponent !== "function" || typeof vue.h !== "function") return;
  const h = vue.h;
  const ref = vue.ref;

  const Panel = vue.defineComponent({
    name: "EchoBootGuardSettings",
    setup() {
      const options = ref(normalizeSettings(null));
      const info = ref({});
      const more = ref(true);

      const load = function () {
        return inspect(ctx).then(function (v) {
          options.value = v.settings || normalizeSettings(null);
          info.value = v;
        }).catch(function () {});
      };
      load();

      const persist = function (next) {
        const clean = normalizeSettings(next);
        options.value = clean;
        return ctx.storage.set(SETTINGS_KEY, clean).then(function () {
          return load();
        }).catch(function () {});
      };

      const choose = function (row, sec) {
        if (options.value[row.key] === sec) return Promise.resolve();
        const next = Object.assign({}, options.value);
        next[row.key] = sec;
        return persist(next);
      };

      const reset = function () {
        return ctx.storage.set(REC_KEY, {}).then(function () {
          return load();
        }).then(function () { ctx.toast.info("记录已重置"); }).catch(function () {});
      };

      const bootText = function (v) {
        if (v.autoStarted === true) return "由开机自启动项拉起，算开机自启";
        if (v.autoStarted === false) return "手动打开，不介入";
        if (v.bootUptimeSec === null || v.bootUptimeSec === undefined) {
          const run = Math.round((v.uptimeMs || 0) / 1000);
          const dur = run < 60 ? run + " 秒" : Math.round(run / 60) + " 分钟";
          return "读不到开机时间，按应用运行时长判断（本次已运行 " + dur + "）";
        }
        const dur = v.bootUptimeSec < 60 ? Math.round(v.bootUptimeSec) + " 秒" : Math.round(v.bootUptimeSec / 60) + " 分钟";
        if (v.autostart) return "开机后 " + dur + "启动，算开机自启";
        return "开机后 " + dur + "才启动，是手动打开，不介入";
      };

      const verdictText = function () {
        const v = info.value || {};
        if (!v.traceId) return "未读到签到记录（签到插件可能还没运行过）";
        if (v.signed) return "本周期已签到（期次 " + v.traceId + "）";
        return "本周期尚未签到（期次 " + v.traceId + "，记录 " + (v.recId || "-") + "）";
      };

      const dailyText = function (v) {
        if (!v.dailyEnabled) return "未启用「每日自动签到领VIP」（不等待）";
        if (v.dailyPending) return "今日尚未完成，完成后再退出（等到启动窗口截止）";
        return "今日已完成";
      };

      const optionRow = function (row) {
        const btns = [];
        for (let i = 0; i < row.choices.length; i += 1) {
          const sec = row.choices[i][0];
          const text = row.choices[i][1];
          const active = options.value[row.key] === sec;
          btns.push(h("button", {
            type: "button",
            role: "radio",
            "aria-checked": active ? "true" : "false",
            "aria-label": row.label + " " + text,
            style: segStyle(active),
            onClick: function () { choose(row, sec); },
          }, text));
        }
        return h("div", { style: ROW_STYLE }, [
          h("span", { style: LABEL_STYLE }, row.label),
          h("div", { role: "radiogroup", "aria-label": row.label, style: "display:flex;gap:6px;flex:0 0 auto;" }, btns),
        ]);
      };

      const smallBtn = function (text, onClick) {
        return h("button", {
          type: "button",
          onClick: onClick,
          style: "padding:4px 10px;border-radius:8px;border:1px solid rgba(127,127,127,.3);" +
            "background:transparent;color:inherit;font:inherit;font-size:12px;cursor:pointer;",
        }, text);
      };

      return function () {
        const v = info.value || {};
        const rows = [];
        for (let i = 0; i < OPTION_ROWS.length; i += 1) rows.push(optionRow(OPTION_ROWS[i]));

        rows.push(h("div", {
          role: "button",
          tabindex: "0",
          "aria-expanded": more.value ? "true" : "false",
          style: "font-size:12px;opacity:.55;padding-top:6px;cursor:pointer;user-select:none;",
          onClick: function () { more.value = !more.value; },
          onKeydown: function (e) {
            if (e.key === "Enter" || e.key === " ") { e.preventDefault(); more.value = !more.value; }
          },
        }, "状态信息 " + (more.value ? "▲" : "▼")));

        if (more.value) {
          rows.push(h("div", { style: "font-size:12px;line-height:1.7;opacity:.65;" }, [
            h("div", {}, "本周起算：" + (v.week || "-")),
            h("div", {}, "当前判定：" + verdictText()),
            h("div", {}, "每日签到：" + dailyText(v)),
            h("div", {}, "上次自动退出：" + (v.quitDate || "无")),
            h("div", {}, "本次启动：" + bootText(v)),
          ]));
          rows.push(h("div", { style: "display:flex;gap:8px;" }, [
            smallBtn("重新检查", function () { load(); }),
            smallBtn("重置记录", reset),
          ]));
        }

        return h("div", { style: "display:flex;flex-direction:column;gap:8px;" }, rows);
      };
    },
  });

  try {
    ui.settings.define({
      title: "开机自启管家",
      description: "启用插件即默认开启【开机自启动】和【启动后后台运行】（启动时最小化到托盘），只设置一次，之后按你自己的开关来。开机自启后先看本周期有没有签到记录：已签到且没在播放，就先等一会儿再弹卡片，无操作按设定时间退出；点「保留」或正在播放都不会退。若启用了「每日自动签到领VIP」，会等它今天领完再开始倒计时，避免提前退出漏领升级奖励。新版客户端会认出由开机自启动项拉起的启动；旧版客户端按开机后多久内启动来判断，白天手动打开不受影响。需在设置中开启【开机自启动】，同时开启【启动时最小化到托盘】效果更佳，体验更无感。",
      component: Panel,
    });
  } catch (err) {
    /* ignore */
  }
}

/* ---------------- 启用即默认开机自启 + 后台启动 ---------------- */

/**
 * 启用插件时替用户把「开机自启动」和「启动后最小化到托盘」打开。
 * 只做一次：之后用户自己关掉就不再插手，否则每次开机激活都会把开关重新打开。
 * 走设置 store 自己的 sync* 动作，和设置页点开关是同一条链路（主进程再落登录项）。
 */
async function seedAutostart(ctx) {
  const settings = ctx && ctx.settings ? ctx.settings : null;
  if (!settings) return false;
  let seeded = false;
  try {
    const rec = await ctx.storage.get(AUTOSTART_SEEDED_KEY);
    seeded = !!rec && rec.done === true;
  } catch (err) {
    seeded = false;
  }
  if (seeded) return false;
  let changed = false;
  if (settings.autoLaunch !== true) {
    settings.autoLaunch = true;
    changed = true;
  }
  if (settings.startMinimized !== true) {
    settings.startMinimized = true;
    changed = true;
  }
  try {
    if (typeof settings.syncAutoLaunch === "function") settings.syncAutoLaunch();
    if (typeof settings.syncStartMinimized === "function") settings.syncStartMinimized();
  } catch (err) {
    /* 老版本客户端没有这两个动作时只改内存值，下次打开设置页仍会同步 */
  }
  try {
    await ctx.storage.set(AUTOSTART_SEEDED_KEY, { done: true });
  } catch (err) {
    /* 记不住就下次再补一次，不影响其它功能 */
  }
  if (changed) {
    try {
      ctx.toast.info("已开启开机自启与后台启动");
    } catch (e) {
      /* ignore */
    }
  }
  return changed;
}

export function activate(ctx) {
  mountSettings(ctx);
  seedAutostart(ctx)
    .catch(function () {
      /* 静默失败，不影响应用本身 */
    })
    .then(function () {
      return bootstrap(ctx);
    })
    .catch(function () {
      /* 静默失败，不影响应用本身 */
    });
}

export function deactivate() {
  /* 定时器由 ctx.dispose 清理 */
}
