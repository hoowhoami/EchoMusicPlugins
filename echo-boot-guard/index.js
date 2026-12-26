/**
 * VIP领完即退 (echo-boot-guard) v2.0.0
 *
 * 定位：配合「自动组队领VIP」+「自动签到领VIP」的收尾插件——
 *       开机自启动后，等本周期组队签到、今天的每日签到和升级奖励都完成后，弹出倒计时卡片，无操作自动退出；
 *       点「保留」则当天不再打扰。启用即默认开启开机自启动与启动后后台运行。
 *
 * 适配：仅适配 EchoMusic >= 2.3.4-beta.4（客户端支持 --autostart 启动标记，
 *       getBootInfo 返回 autoStartArgSupported / autoStarted）；不再兼容旧版客户端，读不到标记一律不介入。
 *       组队读取 plugin:auto-team-vip:lastPeriodId；每日签到读取 plugin:daily-vip-signin:record / settings。
 *
 * 规则：每天最多自动退出一次（quitDate）；只保留「退出倒计时」一个设置；
 *       任一已启用的签到插件没完成就继续等（等多久都不提前退），正在播放时不退。
 * v1.10.0：加入等待自动签到领VIP完成；v1.9.0：改用 --autostart 判断自启；更早版本省略。
 */

const TRACE_KEY = "plugin:auto-team-vip:lastPeriodId";
const TEAM_PLUGIN_ID = "auto-team-vip";
const DAILY_PLUGIN_ID = "daily-vip-signin";
const ENABLED_KEY = "plugins:enabled";
const DAILY_SETTINGS_KEY = "plugin:daily-vip-signin:settings";
const DAILY_RECORD_KEY = "plugin:daily-vip-signin:record";
const REC_KEY = "record";
const SETTINGS_KEY = "settings";
const AUTOSTART_SEEDED_KEY = "autostartSeeded";
const WEEK_FIRST_DAY = 3; // 周三
const POLL_MS = 5 * 1000;

/** 只有一个设置项：退出倒计时（秒） */
export const OPTIONS = {
  promptSec: [3, 5, 10, 15],
};

export const DEFAULT_SETTINGS = {
  promptSec: 15,
};

/** 把存下来的设置洗干净：缺的补默认，坏的改默认，不在档位里就落到最近一档；旧版的其它字段直接丢弃 */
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
  return out;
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

/** 纯决策：什么时候该退、什么时候别动（只适配带 --autostart 标记的新客户端） */
export function decide(state) {
  if (state.autoStarted === false) return "skip-manual";
  if (state.autoStarted !== true) return "skip-unsupported";
  if (!state.teamEnabled && !state.dailyEnabled) return "skip-idle";
  if (state.quitDate && state.quitDate === state.today) return "skip-done";
  if (state.playing) return "wait-playing";
  if (state.teamEnabled && !state.teamSigned) return "wait-team";
  if (state.dailyEnabled && state.dailyPending) return "wait-daily";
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

/** 读 --autostart 启动标记：true 自启拉起、false 手动打开、null 客户端不支持（旧版，不再兼容，直接不介入） */
export async function readAutoStarted(ctx) {
  const api = electronApi(ctx);
  const sys = api && api.system ? api.system : null;
  if (!sys || typeof sys.getBootInfo !== "function") return null;
  try {
    const info = await sys.getBootInfo();
    if (!info || info.autoStartArgSupported !== true || typeof info.autoStarted !== "boolean") return null;
    return info.autoStarted;
  } catch (err) {
    return null;
  }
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

/** 今天（北京时间）的日期键 YYYY-MM-DD，与「自动签到领VIP」的记录日期口径一致 */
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
 * 「自动签到领VIP」今天是否还没完成、需要管家等它：
 * - 插件没启用 → 不等待；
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

/** 读取已启用插件与两边签到状态（只读内部 KV，不改其他插件） */
async function readSigninStates(ctx, today) {
  const map = await readKvValue(ctx, ENABLED_KEY);
  const flags = map && typeof map === "object" ? map : {};
  const teamEnabled = flags[TEAM_PLUGIN_ID] === true;
  const dailyEnabled = flags[DAILY_PLUGIN_ID] === true;
  let traceId = "";
  if (teamEnabled) traceId = await readTraceId(ctx);
  const dailySettings = dailyEnabled ? await readKvValue(ctx, DAILY_SETTINGS_KEY) : undefined;
  const dailyRecord = dailyEnabled ? await readKvValue(ctx, DAILY_RECORD_KEY) : undefined;
  return {
    teamEnabled: teamEnabled,
    traceId: traceId,
    dailyEnabled: dailyEnabled,
    dailyPending: dailyEnabled
      ? isDailySigninPending({ enabled: true, settings: dailySettings, record: dailyRecord, today: today })
      : false,
  };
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
  card.setAttribute("aria-label", "VIP领完即退");
  card.style.cssText = [
    "position:fixed", "right:24px", "bottom:24px", "z-index:2147483000",
    "width:308px", "box-sizing:border-box", "padding:16px",
    "border-radius:14px", "background:rgba(28,28,30,.94)", "color:#fff",
    "box-shadow:0 12px 36px rgba(0,0,0,.4)", "backdrop-filter:blur(12px)",
    "font:13px/1.5 system-ui,-apple-system,Segoe UI,sans-serif",
    "display:flex", "flex-direction:column", "gap:10px",
  ].join(";");

  const title = document.createElement("div");
  title.textContent = "今日已领完";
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
  const wk = weekKey();
  const today = todayKey();
  const autoStarted = await readAutoStarted(ctx);
  const states = await readSigninStates(ctx, beijingDateKey());
  const teamSigned = !states.teamEnabled || isSignedThisPeriod(states.traceId, { id: stored.id || "", week: stored.week || "" }, wk);
  const verdict = decide({
    autoStarted: autoStarted,
    quitDate: stored.quitDate || "",
    today: today,
    playing: isPlayingNow(ctx),
    teamEnabled: states.teamEnabled,
    teamSigned: teamSigned,
    dailyEnabled: states.dailyEnabled,
    dailyPending: states.dailyPending,
  });
  return {
    settings: settings,
    traceId: states.traceId,
    week: wk,
    recId: stored.id || "",
    recWeek: stored.week || "",
    quitDate: stored.quitDate || "",
    autoStarted: autoStarted,
    teamEnabled: states.teamEnabled,
    teamSigned: teamSigned,
    dailyEnabled: states.dailyEnabled,
    dailyPending: states.dailyPending,
    verdict: verdict,
  };
}

async function bootstrap(ctx) {
  const settings = await loadSettings(ctx);
  const promptSec = settings.promptSec;

  const autoStarted = await readAutoStarted(ctx);

  const stored = (await ctx.storage.get(REC_KEY)) || {};
  const today = todayKey();
  if (stored.quitDate === today) return;
  if (autoStarted !== true) return;

  const wk = weekKey();
  let rec = { id: stored.id || "", week: stored.week || "" };
  let timer = null;
  let stopped = false;
  let pending = false;

  const stop = function () {
    stopped = true;
    pending = false;
    if (timer !== null) { clearInterval(timer); timer = null; }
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
    if (isPlayingNow(ctx)) return;
    pending = true;
    showPrompt(promptSec, function () {
      ctx.storage.set(REC_KEY, { id: rec.id, week: rec.week, quitDate: today }).catch(function () {}).then(function () {
        try { ctx.toast.info("好的，今天不再自动退出"); } catch (e) {}
      });
      stop();
    }, kill);
  };

  const check = async function () {
    if (stopped || pending) return;
    const states = await readSigninStates(ctx, beijingDateKey());
    if (states.teamEnabled && states.traceId && (states.traceId !== rec.id || wk !== rec.week)) {
      rec = { id: states.traceId, week: wk };
      await ctx.storage.set(REC_KEY, { id: rec.id, week: rec.week, quitDate: stored.quitDate || "" }).catch(function () {});
    }
    const teamSigned = !states.teamEnabled || isSignedThisPeriod(states.traceId, { id: rec.id, week: rec.week }, wk);
    const verdict = decide({
      autoStarted: autoStarted,
      quitDate: stored.quitDate || "",
      today: today,
      playing: isPlayingNow(ctx),
      teamEnabled: states.teamEnabled,
      teamSigned: teamSigned,
      dailyEnabled: states.dailyEnabled,
      dailyPending: states.dailyPending,
    });
    if (verdict === "quit") arm();
    else if (verdict.indexOf("skip-") === 0) stop();
  };

  await check();
  if (!stopped && !pending) timer = setInterval(check, POLL_MS);
}

/* ---------------- 设置页 ---------------- */

const ROW_STYLE = "display:flex;align-items:center;justify-content:space-between;gap:12px;padding:5px 0;";
const LABEL_STYLE = "font-size:13.5px;";

/** 只保留一个时间项：退出倒计时四档（存储仍用秒） */
const OPTION_ROWS = [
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

      const verdictText = function (v) {
        switch (v.verdict) {
          case "quit": return "已领完，准备退出";
          case "wait-team": return "等组队签到";
          case "wait-daily": return "等每日签到";
          case "wait-playing": return "播放中，先不退";
          case "skip-done": return "今日已退出过";
          case "skip-manual": return "手动打开，不介入";
          case "skip-idle": return "未启用领VIP插件，不介入";
          case "skip-unsupported":
          default:
            return "版本不支持，不介入";
        }
      };

      const teamText = function (v) {
        if (!v.teamEnabled) return "未启用";
        if (!v.traceId) return "还没读到记录";
        return (v.teamSigned ? "本周期已签" : "本周期未签") + "（期次 " + v.traceId + "）";
      };

      const dailyText = function (v) {
        if (!v.dailyEnabled) return "未启用";
        return v.dailyPending ? "今日未完成" : "今日已完成";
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

      const statusCell = function (label, value) {
        return h("div", {
          style: "display:flex;gap:6px;min-width:0;align-items:baseline;",
          title: label + "：" + value,
        }, [
          h("span", { style: "opacity:.6;flex:0 0 auto;" }, label),
          h("span", { style: "min-width:0;overflow-wrap:anywhere;" }, value),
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
          rows.push(h("div", {
            style: "display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 18px;font-size:12px;line-height:1.55;opacity:.72;",
          }, [
            statusCell("组队签到", teamText(v)),
            statusCell("每日签到", dailyText(v)),
            statusCell("当前判定", verdictText(v)),
            statusCell("上次退出", v.quitDate || "无"),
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
      title: "VIP领完即退",
      description: "配合「自动组队领VIP」和「自动签到领VIP」：启用即默认开启【开机自启动】与【启动后后台运行（最小化到托盘）】。开机自启后，等本周期组队签到和今日每日签到都完成且没在播放，弹出倒计时卡片，无操作自动退出；点「保留」或正在播放都不退，手动打开不介入。适配 EchoMusic >=2.3.4-beta.4。",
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
