// echo-boot-guard/src/constants.js
var PLUGIN_DESCRIPTION = "\u914D\u5408\u300C\u81EA\u52A8\u7EC4\u961F\u9886VIP\u300D\u300C\u81EA\u52A8\u7B7E\u5230\u9886VIP\u300D\uFF1A\u9886\u53D6\u5B8C\u6210\u540E\u81EA\u52A8\u9000\u51FA\uFF0C\u64AD\u653E\u65F6\u4E0D\u6253\u6270\u3002";
var TRACE_KEY = "plugin:auto-team-vip:lastPeriodId";
var TEAM_STATUS_KEY = "plugin:auto-team-vip:teamStatus";
var TEAM_SETTINGS_KEY = "plugin:auto-team-vip:settings";
var TEAM_PLUGIN_ID = "auto-team-vip";
var DAILY_PLUGIN_ID = "daily-vip-signin";
var ENABLED_KEY = "plugins:enabled";
var DAILY_RECORD_KEY = "plugin:daily-vip-signin:record";
var DAILY_MONTH_KEY = "plugin:daily-vip-signin:monthSummary";
var DAILY_SETTINGS_KEY = "plugin:daily-vip-signin:settings";
var REC_KEY = "record";
var SETTINGS_KEY = "settings";
var POLL_MS = 5 * 1e3;
var OPTIONS = {
  promptSec: [3, 5, 10, 15],
  autoStartLock: ["none", "login", "daily", "both"]
};
var AUTO_START_LOCK_OPTIONS = [
  { value: "none", label: "\u8DDF\u968F\u5BA2\u6237\u7AEF\u8BBE\u7F6E" },
  { value: "login", label: "\u4EC5\u5F00\u673A\u81EA\u542F\u52A8" },
  { value: "daily", label: "\u4EC5\u6BCF\u65E5\u5B9A\u65F6\u542F\u52A8" },
  { value: "both", label: "\u5F00\u673A\u4E0E\u5B9A\u65F6\u90FD\u542F\u7528" }
];
var AUTO_START_LOCK_TARGETS = {
  none: null,
  login: { autoLaunch: true, dailyEnabled: false },
  daily: { autoLaunch: false, dailyEnabled: true },
  both: { autoLaunch: true, dailyEnabled: true }
};
var DEFAULT_SETTINGS = {
  promptSec: 5,
  autoStartLock: "both",
  lockTray: true
};
var LEGACY_LOCK_DEFAULTS = {
  autoStartLock: "none",
  lockTray: false
};

// echo-boot-guard/src/domain.js
function normalizeSettings(raw) {
  const hasSaved = !!raw && typeof raw === "object";
  const src = hasSaved ? raw : {};
  const lockDefaults = hasSaved ? LEGACY_LOCK_DEFAULTS : DEFAULT_SETTINGS;
  const out = {};
  const numericKeys = ["promptSec"];
  for (let i = 0; i < numericKeys.length; i += 1) {
    const key = numericKeys[i];
    const list = OPTIONS[key];
    let n = Number(src[key]);
    if (!Number.isFinite(n)) n = DEFAULT_SETTINGS[key];
    let best = list[0];
    for (let j = 1; j < list.length; j += 1) {
      if (Math.abs(list[j] - n) < Math.abs(best - n)) best = list[j];
    }
    out[key] = best;
  }
  out.autoStartLock = OPTIONS.autoStartLock.indexOf(src.autoStartLock) >= 0 ? src.autoStartLock : lockDefaults.autoStartLock;
  out.lockTray = typeof src.lockTray === "boolean" ? src.lockTray : lockDefaults.lockTray;
  return out;
}
function pad2(n) {
  return String(n).padStart(2, "0");
}
function dateKey(d) {
  return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
}
function todayKey(date) {
  const d = date instanceof Date ? date : /* @__PURE__ */ new Date();
  return dateKey(d);
}
function toId(value) {
  if (value === null || value === void 0) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return String(value);
  if (typeof value === "object") {
    const keys = ["value", "periodId", "period_id", "id"];
    for (let i = 0; i < keys.length; i += 1) {
      const v = value[keys[i]];
      if (v !== null && v !== void 0 && typeof v !== "object") return String(v).trim();
    }
  }
  return "";
}
function normalizeTeamStatus(raw) {
  if (!raw || typeof raw !== "object") return null;
  const periodId = toId(raw);
  if (!periodId) return null;
  const targetRaw = Number(raw.targetMembers);
  const targetMembers = Number.isFinite(targetRaw) && targetRaw > 0 ? Math.min(100, Math.round(targetRaw)) : 0;
  const count = function(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.min(targetMembers || 100, Math.round(n));
  };
  return {
    periodId,
    targetMembers,
    joined: raw.joined === true,
    joinedCode: typeof raw.joinedCode === "string" ? raw.joinedCode : "",
    joinedMemberCount: count(raw.joinedMemberCount),
    joinedVipDesc: typeof raw.joinedVipDesc === "string" ? raw.joinedVipDesc : "",
    created: raw.created === true,
    createdCode: typeof raw.createdCode === "string" ? raw.createdCode : "",
    createdMemberCount: count(raw.createdMemberCount),
    createdVipDesc: typeof raw.createdVipDesc === "string" ? raw.createdVipDesc : ""
  };
}
function isTeamCompleted(status, currentPeriodId) {
  const st = normalizeTeamStatus(status);
  const pid = toId(currentPeriodId);
  return Boolean(st && pid && st.joined && st.periodId === pid);
}
function isCreatedTeamFull(status) {
  const st = normalizeTeamStatus(status);
  return Boolean(st && st.created && st.targetMembers > 0 && st.createdMemberCount >= st.targetMembers);
}
function cleanRewardDesc(value) {
  return String(value || "").trim().replace(/\s+/g, " ").replace(/^获得\s*/, "");
}
var REWARD_DURATION_RE = /(\d+(?:\.\d+)?)\s*(天|日|小时|时|分钟|分)/;
var REWARD_UNIT_MINUTES = { \u5929: 1440, \u65E5: 1440, \u5C0F\u65F6: 60, \u65F6: 60, \u5206\u949F: 1, \u5206: 1 };
function parseRewardDuration(desc) {
  const match = String(desc || "").match(REWARD_DURATION_RE);
  if (!match) return null;
  const amount = Number(match[1]);
  const rawUnit = match[2];
  const unit = rawUnit === "\u65E5" ? "\u5929" : rawUnit === "\u65F6" ? "\u5C0F\u65F6" : rawUnit === "\u5206" ? "\u5206\u949F" : rawUnit;
  const minutes = amount * REWARD_UNIT_MINUTES[rawUnit];
  if (!Number.isFinite(amount) || amount <= 0 || !Number.isFinite(minutes)) return null;
  return { amount, unit, minutes };
}
function formatRewardNumber(value) {
  return String(Number(Number(value).toFixed(2)));
}
function formatRewardMinutes(minutes) {
  if (minutes >= 1440) return formatRewardNumber(minutes / 1440) + "\u5929";
  if (minutes >= 60) return formatRewardNumber(minutes / 60) + "\u5C0F\u65F6";
  return formatRewardNumber(minutes) + "\u5206\u949F";
}
function rewardVipType(desc) {
  const cleaned = cleanRewardDesc(desc);
  if (!cleaned) return "";
  if (/概念\s*VIP|svip/i.test(cleaned)) return "\u6982\u5FF5VIP";
  if (/畅听\s*VIP|tvip/i.test(cleaned)) return "\u7545\u542CVIP";
  if (/VIP/i.test(cleaned)) return "\u7545\u542CVIP";
  return cleaned;
}
function currentTeamStatus(input) {
  const s = input || {};
  const st = normalizeTeamStatus(s.teamStatus);
  const pid = toId(s.traceId);
  if (!st || !pid || st.periodId !== pid) return null;
  return st;
}
function teamRewardText(input) {
  const s = input || {};
  if (s.teamPluginEnabled !== true || s.teamAutoEnabled !== true) return "";
  const st = currentTeamStatus(s);
  if (!st) return "";
  const rewards = [];
  const add = function(desc) {
    const cleaned = cleanRewardDesc(desc);
    if (!cleaned) return;
    const type = rewardVipType(desc);
    if (!type) return;
    const isVipType = type === "\u6982\u5FF5VIP" || type === "\u7545\u542CVIP";
    const parsed = isVipType ? parseRewardDuration(cleaned) : null;
    let entry = rewards.find(function(item) {
      return item.type === type;
    });
    if (!entry) {
      entry = { type, minutes: 0, durationCount: 0, rawLabel: cleaned };
      rewards.push(entry);
    }
    if (parsed) {
      entry.minutes += parsed.minutes;
      entry.durationCount += 1;
    }
  };
  if (st.joined) add(st.joinedVipDesc);
  if (isCreatedTeamFull(st)) add(st.createdVipDesc);
  return rewards.map(function(item) {
    if (item.durationCount > 0) return formatRewardMinutes(item.minutes) + item.type;
    return item.rawLabel || item.type;
  }).join("\u3001");
}
function teamStatusText(input) {
  const s = input || {};
  if (s.teamPluginEnabled !== true) return "\u672A\u542F\u7528";
  if (s.teamAutoEnabled !== true) return "\u672A\u5F00\u542F\u81EA\u52A8\u7EC4\u961F";
  const st = currentTeamStatus(s);
  const parts = [];
  if (st && st.joined) parts.push("\u5DF2\u52A0\u5165");
  if (st && isCreatedTeamFull(st)) parts.push("\u81EA\u5EFA\u961F\u5DF2\u6EE1\u5458");
  if (!parts.length) parts.push("\u672A\u52A0\u5165");
  const reward = teamRewardText(s);
  if (reward) parts.push("\u83B7\u5F97 " + reward);
  return parts.join(" \xB7 ");
}
function monthSigninText(input) {
  const s = input || {};
  if (s.dailyPluginEnabled === true && s.dailyEnabled !== true) return "\u5DF2\u5173\u95ED";
  if (s.dailyEnabled !== true) return "\u672A\u542F\u7528";
  const m = s.monthSummary;
  if (!m || typeof m !== "object") return "\u6682\u65E0";
  if (m.error) return String(m.error) === "\u672A\u767B\u5F55" ? "\u672A\u767B\u5F55" : "\u67E5\u8BE2\u5931\u8D25";
  const month = typeof m.month === "string" ? m.month.trim() : "";
  const currentMonth = typeof s.currentMonth === "string" ? s.currentMonth.trim() : "";
  if (!month || !currentMonth || month !== currentMonth) return "\u6682\u65E0";
  const types = Array.isArray(m.types) ? m.types.map(function(item) {
    return String(item || "").trim();
  }).filter(Boolean) : [];
  const uniqueTypes = Array.from(new Set(types));
  const byType = Array.isArray(m.byType) ? m.byType : [];
  const partsByType = [];
  for (let i = 0; i < byType.length; i += 1) {
    const item = byType[i] || {};
    const type = String(item.type || "").trim();
    const typeDays = Number(item.days);
    if (type && Number.isFinite(typeDays) && typeDays > 0) {
      partsByType.push(Math.round(typeDays) + "\u5929" + type);
    }
  }
  if (partsByType.length) return "\u672C\u6708\u5DF2\u9886\u53D6 " + partsByType.join("\u3001");
  const days = Number(m.days);
  const hasDays = Number.isFinite(days) && days >= 0;
  if (hasDays) {
    const dayText = "\u672C\u6708\u5DF2\u9886\u53D6 " + Math.round(days) + " \u5929";
    return uniqueTypes.length ? dayText + "\uFF08" + uniqueTypes.join("\u3001") + "\uFF09" : dayText;
  }
  if (uniqueTypes.length) return "\u672C\u6708\u5DF2\u9886\u53D6 " + uniqueTypes.join("\u3001");
  const legacyText = typeof m.text === "string" ? m.text.trim() : "";
  if (legacyText) return legacyText;
  return "\u6682\u65E0";
}
function dailyStatusText(input) {
  const s = input || {};
  if (s.dailyPluginEnabled === true && s.dailyEnabled !== true) return "\u5DF2\u5173\u95ED";
  if (s.dailyEnabled !== true) return "\u672A\u542F\u7528";
  return (s.dailyPending ? "\u4ECA\u65E5\u672A\u5B8C\u6210" : "\u4ECA\u65E5\u5DF2\u5B8C\u6210") + " \xB7 " + monthSigninText(s);
}
function decide(state) {
  if (state.autoStarted === false) return "skip-manual";
  if (state.autoStarted !== true) return "skip-unsupported";
  if (!state.teamEnabled && !state.dailyEnabled) return "skip-idle";
  if (state.quitDate && state.quitDate === state.today) return "skip-done";
  if (state.playing) return "wait-playing";
  if (state.teamEnabled && !state.teamCompleted) return "wait-team";
  if (state.dailyEnabled && state.dailyPending) return "wait-daily";
  return "quit";
}
function beijingDateKey(date) {
  const d = date instanceof Date ? date : /* @__PURE__ */ new Date();
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(d);
  } catch (err) {
    const t = new Date(d.getTime() + 8 * 3600 * 1e3);
    return t.getUTCFullYear() + "-" + pad2(t.getUTCMonth() + 1) + "-" + pad2(t.getUTCDate());
  }
}
function isDailySigninPending(input) {
  const s = input || {};
  if (s.enabled !== true) return false;
  if (s.record && typeof s.record === "object" && s.record.date === s.today && s.record.done === true) return false;
  return true;
}

// echo-boot-guard/src/context.js
function electronApi(ctx) {
  try {
    if (typeof window !== "undefined" && window.electron) return window.electron;
  } catch (err) {
  }
  return ctx && ctx.electron ? ctx.electron : null;
}
async function readAutoStarted(ctx) {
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
  if (!store || typeof store.getKv !== "function") return void 0;
  try {
    return await store.getKv(key);
  } catch (err) {
    return void 0;
  }
}
async function readTraceId(ctx) {
  return toId(await readKvValue(ctx, TRACE_KEY));
}
async function readSigninStates(ctx, today) {
  const map = await readKvValue(ctx, ENABLED_KEY);
  const flags = map && typeof map === "object" ? map : {};
  const teamPluginEnabled = flags[TEAM_PLUGIN_ID] === true;
  let teamAutoEnabled = false;
  const dailyPluginEnabled = flags[DAILY_PLUGIN_ID] === true;
  let dailyAutoEnabled = true;
  if (dailyPluginEnabled) {
    const dailySettings = await readKvValue(ctx, DAILY_SETTINGS_KEY);
    dailyAutoEnabled = !(dailySettings && typeof dailySettings === "object" && dailySettings.autoSignEnabled === false);
  }
  const dailyEnabled = dailyPluginEnabled && dailyAutoEnabled;
  let traceId = "";
  let teamStatus = null;
  if (teamPluginEnabled) {
    const teamSettings = await readKvValue(ctx, TEAM_SETTINGS_KEY);
    teamAutoEnabled = Boolean(teamSettings && typeof teamSettings === "object" && teamSettings.autoEnabled === true);
    traceId = await readTraceId(ctx);
    teamStatus = normalizeTeamStatus(await readKvValue(ctx, TEAM_STATUS_KEY));
  }
  const teamEnabled = teamPluginEnabled && teamAutoEnabled;
  const teamCompleted = !teamEnabled || isTeamCompleted(teamStatus, traceId);
  const dailyRecord = dailyEnabled ? await readKvValue(ctx, DAILY_RECORD_KEY) : void 0;
  const dailyMonthSummary = dailyPluginEnabled ? await readKvValue(ctx, DAILY_MONTH_KEY) : void 0;
  return {
    teamPluginEnabled,
    teamAutoEnabled,
    teamEnabled,
    traceId,
    teamStatus,
    teamCompleted,
    dailyPluginEnabled,
    dailyAutoEnabled,
    dailyEnabled,
    dailyPending: dailyEnabled ? isDailySigninPending({ enabled: true, record: dailyRecord, today }) : false,
    monthSummary: dailyMonthSummary && typeof dailyMonthSummary === "object" ? dailyMonthSummary : null,
    currentMonth: String(today || "").slice(0, 7)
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
  }
  for (let i = 0; i < senders.length; i += 1) {
    try {
      senders[i].send("quit-app");
      return true;
    } catch (err) {
    }
  }
  return false;
}
function isPlayingNow(ctx) {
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

// echo-boot-guard/src/settings.js
async function loadSettings(ctx) {
  let saved = null;
  try {
    saved = await ctx.storage.get(SETTINGS_KEY);
  } catch (err) {
    saved = null;
  }
  return normalizeSettings(saved);
}
function lockModeLabel(mode) {
  for (let i = 0; i < AUTO_START_LOCK_OPTIONS.length; i += 1) {
    if (AUTO_START_LOCK_OPTIONS[i].value === mode) return AUTO_START_LOCK_OPTIONS[i].label;
  }
  return "\u8DDF\u968F\u5BA2\u6237\u7AEF\u8BBE\u7F6E";
}
function planStartupLocks(settings, state, supportsDaily) {
  const saved = normalizeSettings(settings);
  const current = state || {};
  const plan = { mode: saved.autoStartLock, unsupported: false, daily: null, autoLaunch: null, tray: null };
  const target = AUTO_START_LOCK_TARGETS[saved.autoStartLock] || null;
  if (target) {
    if (target.dailyEnabled === true && supportsDaily !== true) {
      plan.unsupported = true;
    } else {
      if (supportsDaily === true) {
        const currentDaily = !!(current.dailyLaunch && current.dailyLaunch.enabled === true);
        if (currentDaily !== target.dailyEnabled) plan.daily = target.dailyEnabled;
      } else if (target.dailyEnabled === false) {
        if (current.dailyLaunch && current.dailyLaunch.enabled === true) plan.unsupported = true;
      }
      if (!plan.unsupported && current.autoLaunch !== target.autoLaunch) plan.autoLaunch = target.autoLaunch;
    }
  }
  if (saved.lockTray === true && current.startMinimized !== true) plan.tray = true;
  return plan;
}

// echo-boot-guard/src/inspect.js
async function inspect(ctx) {
  const settings = await loadSettings(ctx);
  const stored = await ctx.storage.get(REC_KEY) || {};
  const today = todayKey();
  const autoStarted = await readAutoStarted(ctx);
  const states = await readSigninStates(ctx, beijingDateKey());
  const verdict = decide({
    autoStarted,
    quitDate: stored.quitDate || "",
    today,
    playing: isPlayingNow(ctx),
    teamEnabled: states.teamEnabled,
    teamCompleted: states.teamCompleted,
    dailyEnabled: states.dailyEnabled,
    dailyPending: states.dailyPending
  });
  return {
    settings,
    traceId: states.traceId,
    quitDate: stored.quitDate || "",
    autoStarted,
    teamPluginEnabled: states.teamPluginEnabled,
    teamAutoEnabled: states.teamAutoEnabled,
    teamEnabled: states.teamEnabled,
    teamStatus: states.teamStatus,
    teamCompleted: states.teamCompleted,
    dailyPluginEnabled: states.dailyPluginEnabled,
    dailyAutoEnabled: states.dailyAutoEnabled,
    dailyEnabled: states.dailyEnabled,
    dailyPending: states.dailyPending,
    monthSummary: states.monthSummary,
    currentMonth: states.currentMonth,
    verdict
  };
}

// echo-boot-guard/src/startup-locks.js
function infoToast(ctx, message) {
  try {
    if (ctx && ctx.toast && typeof ctx.toast.info === "function") ctx.toast.info(message);
  } catch (err) {
  }
}
async function enforceStartupLocks(ctx) {
  const settings = ctx && ctx.settings ? ctx.settings : null;
  if (!settings) return { changed: false, unsupported: false, failed: false };
  const saved = await loadSettings(ctx);
  const supportsDaily = typeof settings.updateDailyLaunch === "function";
  const plan = planStartupLocks(saved, settings, supportsDaily);
  let changed = false;
  if (plan.daily !== null) {
    let ok = true;
    try {
      const result = await settings.updateDailyLaunch({ enabled: plan.daily });
      if (result && result.ok === false) ok = false;
    } catch (err) {
      ok = false;
    }
    if (!ok) {
      infoToast(ctx, "\u66F4\u65B0\u542F\u52A8\u9501\u5B9A\u8BBE\u7F6E\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
      return { changed: false, unsupported: false, failed: true };
    }
    changed = true;
  }
  if (plan.autoLaunch !== null) {
    settings.autoLaunch = plan.autoLaunch;
    changed = true;
    try {
      if (typeof settings.syncAutoLaunch === "function") settings.syncAutoLaunch();
    } catch (err) {
    }
  }
  if (plan.tray === true) {
    settings.startMinimized = true;
    changed = true;
    try {
      if (typeof settings.syncStartMinimized === "function") settings.syncStartMinimized();
    } catch (err) {
    }
  }
  if (plan.unsupported) {
    infoToast(ctx, "\u5F53\u524D\u5BA2\u6237\u7AEF\u4E0D\u652F\u6301\u6BCF\u65E5\u5B9A\u65F6\u542F\u52A8\uFF0C\u65E0\u6CD5\u9501\u5B9A\u4E3A\u8BE5\u65B9\u5F0F");
  } else if (changed) {
    const parts = [];
    if (plan.daily !== null || plan.autoLaunch !== null) parts.push("\u81EA\u542F\u52A8\u65B9\u5F0F\u5DF2\u9501\u5B9A\u4E3A" + lockModeLabel(plan.mode));
    if (plan.tray === true) parts.push("\u5DF2\u9501\u5B9A\u540E\u53F0\u9759\u9ED8\u542F\u52A8");
    infoToast(ctx, parts.join("\uFF0C"));
  }
  return { changed, unsupported: plan.unsupported, failed: false };
}
var lockQueue = Promise.resolve();
function applyStartupLocks(ctx) {
  const run = function() {
    return enforceStartupLocks(ctx).catch(function() {
      return { changed: false, unsupported: false, failed: true };
    });
  };
  lockQueue = lockQueue.then(run, run);
  return lockQueue;
}
function watchStartupLocks(ctx) {
  const settings = ctx && ctx.settings ? ctx.settings : null;
  const vue = ctx && ctx.vue ? ctx.vue : null;
  if (!settings || !vue || typeof vue.watch !== "function") return;
  let stopWatch = null;
  try {
    stopWatch = vue.watch(
      function() {
        return [
          settings.autoLaunch,
          settings.startMinimized,
          !!(settings.dailyLaunch && settings.dailyLaunch.enabled === true)
        ];
      },
      function() {
        applyStartupLocks(ctx);
      },
      { flush: "post" }
    );
  } catch (err) {
    stopWatch = null;
  }
  if (typeof stopWatch === "function" && typeof ctx.dispose === "function") ctx.dispose(stopWatch);
}

// echo-boot-guard/src/startup-settings.js
var persistQueue = Promise.resolve();
async function persistNow(ctx, next) {
  const clean = normalizeSettings(next);
  const previous = await loadSettings(ctx);
  try {
    await ctx.storage.set(SETTINGS_KEY, clean);
  } catch (err) {
    return { ok: false, error: "storage", settings: previous };
  }
  const result = await applyStartupLocks(ctx);
  if (!result || result.failed || result.unsupported) {
    try {
      await ctx.storage.set(SETTINGS_KEY, previous);
    } catch (err) {
    }
    await applyStartupLocks(ctx);
    return {
      ok: false,
      error: result && result.failed ? "apply-failed" : "unsupported",
      settings: previous
    };
  }
  return { ok: true, settings: clean };
}
function persistSettings(ctx, next) {
  const run = function() {
    return persistNow(ctx, next).catch(function() {
      return { ok: false, error: "apply-failed", settings: normalizeSettings(null) };
    });
  };
  const job = persistQueue.then(run, run);
  persistQueue = job.then(function() {
  }, function() {
  });
  return job;
}

// echo-boot-guard/src/prompt.js
function showPrompt(seconds, onKeep, onQuit) {
  if (typeof document === "undefined" || !document.body) {
    setTimeout(onQuit, seconds * 1e3);
    return { close: function() {
    } };
  }
  const card = document.createElement("div");
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", "VIP\u9886\u5B8C\u5373\u9000");
  card.style.cssText = [
    "position:fixed",
    "right:24px",
    "bottom:24px",
    "z-index:2147483000",
    "width:308px",
    "box-sizing:border-box",
    "padding:16px",
    "border-radius:14px",
    "background:rgba(28,28,30,.94)",
    "color:#fff",
    "box-shadow:0 12px 36px rgba(0,0,0,.4)",
    "backdrop-filter:blur(12px)",
    "font:13px/1.5 system-ui,-apple-system,Segoe UI,sans-serif",
    "display:flex",
    "flex-direction:column",
    "gap:10px"
  ].join(";");
  const title = document.createElement("div");
  title.textContent = "\u4ECA\u65E5\u5DF2\u9886\u5B8C";
  title.style.cssText = "font-weight:600;font-size:14px;";
  const body = document.createElement("div");
  body.style.cssText = "opacity:.75;font-size:12.5px;";
  body.textContent = "\u8FD8\u6709 " + seconds + " \u79D2\u81EA\u52A8\u9000\u51FA\u5E94\u7528\u3002";
  const row = document.createElement("div");
  row.style.cssText = "display:flex;gap:8px;justify-content:flex-end;margin-top:2px;";
  const keep = document.createElement("button");
  keep.type = "button";
  keep.textContent = "\u4FDD\u7559";
  keep.style.cssText = "padding:7px 14px;border-radius:9px;border:0;cursor:pointer;background:var(--color-primary,#22c55e);color:var(--color-on-primary,#fff);font:inherit;font-weight:600;";
  const now = document.createElement("button");
  now.type = "button";
  now.textContent = "\u7ACB\u5373\u9000\u51FA";
  now.style.cssText = "padding:7px 14px;border-radius:9px;cursor:pointer;font:inherit;border:1px solid rgba(255,255,255,.22);background:transparent;color:inherit;";
  row.appendChild(now);
  row.appendChild(keep);
  card.appendChild(title);
  card.appendChild(body);
  card.appendChild(row);
  document.body.appendChild(card);
  let left = seconds;
  const tick = setInterval(function() {
    left -= 1;
    body.textContent = "\u8FD8\u6709 " + Math.max(0, left) + " \u79D2\u81EA\u52A8\u9000\u51FA\u5E94\u7528\u3002";
    if (left <= 0) {
      done();
      onQuit();
    }
  }, 1e3);
  function done() {
    clearInterval(tick);
    if (card.parentNode) card.parentNode.removeChild(card);
  }
  keep.addEventListener("click", function() {
    done();
    onKeep();
  });
  now.addEventListener("click", function() {
    done();
    onQuit();
  });
  return { close: done };
}

// echo-boot-guard/src/ui/select.css
var select_default = '.ebg-select-trigger{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:space-between;gap:8px;width:180px;height:36px;padding:0 12px;border:0;border-radius:var(--radius-control,6px);background:var(--field-bg,color-mix(in srgb,#ffffff 5%,transparent));box-shadow:var(--control-neutral-action-shadow,0 1px 2px #0000000f);color:var(--floating-text-main,#fff);font-family:inherit;font-size:13px;font-weight:500;line-height:20px;text-align:left;cursor:pointer;outline:none;transition:background-color .15s ease,color .15s ease,box-shadow .15s ease;}\n.ebg-select-trigger:hover{background:var(--control-hover-bg,color-mix(in srgb,#ffffff 10%,transparent));}\n.ebg-select-trigger:active{background:var(--control-neutral-pressed-bg,color-mix(in srgb,#ffffff 14%,transparent));}\n.ebg-select-trigger[data-state="open"]{background:var(--control-active-bg,color-mix(in srgb,#2bee8b 12%,transparent));color:var(--floating-accent-text,#2bee8b);box-shadow:var(--control-active-shadow,0 1px 2px #0000000f);}\n.ebg-select-trigger:focus-visible{box-shadow:0 0 0 2px color-mix(in srgb,var(--floating-accent-text,#2bee8b) 55%,transparent);}\n.ebg-select-value{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}\n.ebg-select-arrow{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;color:#cacaca;transition:transform .15s ease,color .15s ease;}\n.ebg-select-trigger[data-state="open"] .ebg-select-arrow{color:currentColor;transform:rotate(180deg);}\n.ebg-select-menu{position:fixed;box-sizing:border-box;z-index:9999;padding:6px;border-radius:var(--radius-popover,10px);border:1px solid var(--surface-outline,color-mix(in srgb,#ffffff 10%,transparent));background:var(--floating-surface-bg,rgba(41,41,43,.82));-webkit-backdrop-filter:var(--floating-surface-filter,blur(24px) saturate(140%));backdrop-filter:var(--floating-surface-filter,blur(24px) saturate(140%));box-shadow:var(--shadow-elevated,0 12px 32px #0000005c,0 2px 6px #0000002e);color:var(--floating-text-main,#fff);outline:none;animation:ebg-select-in .12s ease-out;}\n.ebg-select-list{display:flex;flex-direction:column;gap:2px;max-height:min(320px,60vh);overflow:auto;}\n.ebg-select-item{box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;height:36px;padding:0 10px;border:0;border-radius:6px;background:transparent;color:inherit;font-family:inherit;font-size:13px;font-weight:600;line-height:20px;text-align:left;cursor:pointer;outline:none;}\n.ebg-select-item.is-active{background:var(--control-hover-bg,color-mix(in srgb,#ffffff 10%,transparent));}\n.ebg-select-item.is-selected{color:var(--floating-accent-text,var(--color-primary-text,#2bee8b));}\n.ebg-select-item.is-selected.is-active{background:var(--control-active-bg,color-mix(in srgb,#2bee8b 12%,transparent));}\n.ebg-select-item.is-selected:active{background:var(--control-accent-pressed-bg,color-mix(in srgb,#2bee8b 22%,transparent));}\n.ebg-select-item:focus-visible{box-shadow:inset 0 0 0 1px var(--floating-accent-text,var(--color-primary-text,#2bee8b));}\n.ebg-select-item-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}\n.ebg-select-item-check{flex:0 0 14px;width:14px;height:14px;display:inline-flex;align-items:center;justify-content:center;}\n@keyframes ebg-select-in{from{opacity:0;transform:translateY(-2px) scale(.985);}to{opacity:1;transform:none;}}\n@media (prefers-reduced-motion:reduce){.ebg-select-menu{animation:none;}.ebg-select-arrow,.ebg-select-trigger{transition:none;}}\n';

// echo-boot-guard/src/ui/echo-select.js
var ECHO_SELECT_STYLE_ID = "echo-boot-guard-select-style";
function ensureEchoSelectStyles() {
  if (typeof document === "undefined") return;
  if (document.getElementById(ECHO_SELECT_STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = ECHO_SELECT_STYLE_ID;
  style.textContent = select_default;
  (document.head || document.documentElement).appendChild(style);
}
function createEchoSelect(vue) {
  const h = vue.h;
  const ref = vue.ref;
  const nextTick = vue.nextTick || function(fn) {
    setTimeout(fn, 0);
  };
  return vue.defineComponent({
    name: "EchoBootGuardSelect",
    props: {
      modelValue: { type: String, required: true },
      options: { type: Array, required: true },
      ariaLabel: { type: String, default: "" },
      onChange: { type: Function, required: true }
    },
    setup(props) {
      const open = ref(false);
      const activeIndex = ref(-1);
      const triggerEl = ref(null);
      const menuEl = ref(null);
      const menuStyle = ref({});
      const listId = "echo-boot-guard-lock-options";
      const selectedIndex = function() {
        for (let i = 0; i < props.options.length; i += 1) {
          if (props.options[i].value === props.modelValue) return i;
        }
        return -1;
      };
      const selectedLabel = function() {
        const idx = selectedIndex();
        return idx >= 0 ? props.options[idx].label : props.options[0] ? props.options[0].label : "";
      };
      const updatePosition = function() {
        const trigger = triggerEl.value;
        if (!trigger) return;
        const rect = trigger.getBoundingClientRect();
        const count = props.options.length;
        const menuHeight = 12 + count * 36 + Math.max(0, count - 1) * 2;
        const width = Math.min(480, Math.max(180, rect.width));
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const left = Math.max(12, Math.min(rect.right - width, vw - width - 12));
        let top = rect.bottom + 6;
        if (top + menuHeight > vh - 12) {
          const above = rect.top - 6 - menuHeight;
          top = above >= 12 ? above : Math.max(12, vh - menuHeight - 12);
        }
        menuStyle.value = { left: left + "px", top: top + "px", width: width + "px" };
      };
      const onDocPointerDown = function(e) {
        if (!open.value) return;
        const target = e.target;
        if (triggerEl.value && triggerEl.value.contains(target)) return;
        if (menuEl.value && menuEl.value.contains(target)) return;
        setOpen(false);
      };
      const onViewportChange = function() {
        if (open.value) updatePosition();
      };
      const bindGlobal = function() {
        document.addEventListener("pointerdown", onDocPointerDown, true);
        window.addEventListener("resize", onViewportChange);
        window.addEventListener("scroll", onViewportChange, true);
      };
      const unbindGlobal = function() {
        document.removeEventListener("pointerdown", onDocPointerDown, true);
        window.removeEventListener("resize", onViewportChange);
        window.removeEventListener("scroll", onViewportChange, true);
      };
      const setOpen = function(next) {
        if (open.value === next) return;
        open.value = next;
        if (next) {
          const idx = selectedIndex();
          activeIndex.value = idx >= 0 ? idx : 0;
          bindGlobal();
          nextTick(updatePosition);
        } else {
          activeIndex.value = -1;
          unbindGlobal();
        }
      };
      const focusTrigger = function() {
        if (triggerEl.value && typeof triggerEl.value.focus === "function") triggerEl.value.focus();
      };
      const closeAndFocus = function() {
        setOpen(false);
        focusTrigger();
      };
      const commit = function(index) {
        if (index < 0 || index >= props.options.length) return;
        const opt = props.options[index];
        props.onChange(opt.value);
        closeAndFocus();
      };
      const move = function(delta) {
        const len = props.options.length;
        if (!len) return;
        let idx = activeIndex.value;
        if (idx < 0) idx = selectedIndex();
        if (idx < 0) idx = 0;
        activeIndex.value = (idx + delta + len) % len;
      };
      const onTriggerKeydown = function(e) {
        if (e.key === "Tab") {
          setOpen(false);
          return;
        }
        if (e.key === "Escape") {
          if (open.value) {
            e.preventDefault();
            e.stopPropagation();
            closeAndFocus();
          }
          return;
        }
        if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") {
          e.preventDefault();
          e.stopPropagation();
          if (!open.value) {
            setOpen(true);
            return;
          }
          if (e.key === "Home") activeIndex.value = 0;
          else if (e.key === "End") activeIndex.value = props.options.length - 1;
          else move(e.key === "ArrowDown" ? 1 : -1);
          return;
        }
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          e.stopPropagation();
          if (!open.value) {
            setOpen(true);
            return;
          }
          commit(activeIndex.value);
        }
      };
      const icon = function(pathData) {
        return h("svg", {
          xmlns: "http://www.w3.org/2000/svg",
          width: 14,
          height: 14,
          viewBox: "0 0 24 24",
          "aria-hidden": "true",
          focusable: "false"
        }, [
          h("path", {
            d: pathData,
            fill: "none",
            stroke: "currentColor",
            "stroke-width": 2,
            "stroke-linecap": "round",
            "stroke-linejoin": "round"
          })
        ]);
      };
      if (typeof vue.onBeforeUnmount === "function") {
        vue.onBeforeUnmount(function() {
          if (open.value) unbindGlobal();
        });
      }
      return function() {
        const trigger = h("button", {
          ref: triggerEl,
          type: "button",
          class: "ebg-select-trigger",
          role: "combobox",
          "aria-label": props.ariaLabel,
          "aria-haspopup": "listbox",
          "aria-expanded": open.value ? "true" : "false",
          "aria-controls": open.value ? listId : void 0,
          "aria-activedescendant": open.value && activeIndex.value >= 0 ? listId + "-" + props.options[activeIndex.value].value : void 0,
          "data-state": open.value ? "open" : "closed",
          "data-ebg-select-trigger": props.ariaLabel,
          onClick: function() {
            setOpen(!open.value);
          },
          onKeydown: onTriggerKeydown
        }, [
          h("span", { class: "ebg-select-value" }, selectedLabel()),
          h("span", { class: "ebg-select-arrow", "aria-hidden": "true" }, [icon("m6 9 6 6 6-6")])
        ]);
        if (!open.value) return h("div", { class: "ebg-select-wrap" }, [trigger]);
        const items = [];
        for (let i = 0; i < props.options.length; i += 1) {
          const opt = props.options[i];
          const selected = opt.value === props.modelValue;
          const active = i === activeIndex.value;
          items.push(h("button", {
            key: opt.value,
            id: listId + "-" + opt.value,
            type: "button",
            role: "option",
            tabindex: "-1",
            class: {
              "ebg-select-item": true,
              "is-selected": selected,
              "is-active": active
            },
            "aria-selected": selected ? "true" : "false",
            "data-ebg-select-option": opt.value,
            onMouseenter: function() {
              activeIndex.value = i;
            },
            onMousedown: function(e) {
              e.preventDefault();
            },
            onClick: function() {
              commit(i);
            }
          }, [
            h("span", { class: "ebg-select-item-text" }, opt.label),
            h("span", { class: "ebg-select-item-check", "aria-hidden": "true" }, selected ? [icon("m5 12 5 5L20 7")] : [])
          ]));
        }
        const menu = vue.Teleport ? h(vue.Teleport, { to: "body" }, [
          h("div", {
            ref: menuEl,
            id: listId,
            class: "ebg-select-menu",
            style: menuStyle.value,
            role: "listbox",
            "aria-label": props.ariaLabel,
            onMouseleave: function() {
              const idx = selectedIndex();
              activeIndex.value = idx >= 0 ? idx : 0;
            }
          }, [h("div", { class: "ebg-select-list" }, items)])
        ]) : null;
        return h("div", { class: "ebg-select-wrap" }, menu ? [trigger, menu] : [trigger]);
      };
    }
  });
}

// echo-boot-guard/src/ui/settings-panel.js
var ROW_STYLE = "display:flex;align-items:center;justify-content:space-between;gap:12px;padding:5px 0;";
var LABEL_STYLE = "font-size:13.5px;";
var OPTION_ROWS = [
  { key: "promptSec", label: "\u9000\u51FA\u5012\u8BA1\u65F6", choices: [[3, "3 \u79D2"], [5, "5 \u79D2"], [10, "10 \u79D2"], [15, "15 \u79D2"]] }
];
var PILL_BASE = "width:64px;box-sizing:border-box;padding:5px 0;text-align:center;border-radius:8px;font:inherit;font-size:12.5px;cursor:pointer;";
function segStyle(active) {
  if (active) {
    return PILL_BASE + "border:1px solid transparent;background:var(--color-primary,#22c55e);color:var(--color-on-primary,#fff);font-weight:600;";
  }
  return PILL_BASE + "border:1px solid rgba(127,127,127,.3);background:transparent;color:inherit;opacity:.85;";
}
function switchStyle(on) {
  return "position:relative;flex:0 0 auto;width:38px;height:22px;padding:0;border:0;border-radius:11px;cursor:pointer;transition:background .15s;background:" + (on ? "var(--color-primary,#22c55e)" : "rgba(127,127,127,.35)") + ";";
}
function knobStyle(on) {
  return "position:absolute;top:3px;left:" + (on ? "19px" : "3px") + ";width:16px;height:16px;border-radius:50%;background:var(--color-on-primary,#fff);box-shadow:0 1px 2px rgba(0,0,0,.25);transition:left .15s;";
}
function mountSettings(ctx) {
  ensureEchoSelectStyles();
  const ui = ctx.ui;
  const vue = ctx.vue || {};
  if (!ui || !ui.settings || typeof ui.settings.define !== "function") return;
  if (typeof vue.defineComponent !== "function" || typeof vue.h !== "function") return;
  const h = vue.h;
  const ref = vue.ref;
  const EchoSelect = createEchoSelect(vue);
  const Panel = vue.defineComponent({
    name: "EchoBootGuardSettings",
    setup() {
      const options = ref(normalizeSettings(null));
      const info = ref({});
      const more = ref(true);
      const load = function() {
        return inspect(ctx).then(function(v) {
          options.value = v.settings || normalizeSettings(null);
          info.value = v;
        }).catch(function() {
        });
      };
      load();
      const persist = function(next) {
        const clean = normalizeSettings(next);
        options.value = clean;
        return persistSettings(ctx, clean).then(function(result) {
          return load().then(function() {
            if (result && result.ok === false && result.error === "storage") {
              try {
                ctx.toast.info("\u4FDD\u5B58\u8BBE\u7F6E\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
              } catch (err) {
              }
            }
            return result;
          });
        }).catch(function() {
          return load();
        });
      };
      const choose = function(row, sec) {
        if (options.value[row.key] === sec) return Promise.resolve();
        const next = Object.assign({}, options.value);
        next[row.key] = sec;
        return persist(next);
      };
      const chooseLock = function(value) {
        if (options.value.autoStartLock === value) return Promise.resolve();
        const next = Object.assign({}, options.value);
        next.autoStartLock = value;
        return persist(next);
      };
      const toggleTray = function() {
        const next = Object.assign({}, options.value);
        next.lockTray = !next.lockTray;
        return persist(next);
      };
      const reset = function() {
        return ctx.storage.set(REC_KEY, {}).then(function() {
          return load();
        }).then(function() {
          ctx.toast.info("\u8BB0\u5F55\u5DF2\u91CD\u7F6E");
        }).catch(function() {
        });
      };
      const verdictText = function(v) {
        switch (v.verdict) {
          case "quit":
            return "\u5DF2\u9886\u5B8C\uFF0C\u51C6\u5907\u9000\u51FA";
          case "wait-team":
            return "\u7B49\u7EC4\u961F\u9886VIP";
          case "wait-daily":
            return "\u7B49\u6BCF\u65E5\u7B7E\u5230";
          case "wait-playing":
            return "\u64AD\u653E\u4E2D\uFF0C\u5148\u4E0D\u9000";
          case "skip-done":
            return "\u4ECA\u65E5\u5DF2\u9000\u51FA\u8FC7";
          case "skip-manual":
            return "\u624B\u52A8\u6253\u5F00\uFF0C\u4E0D\u4ECB\u5165";
          case "skip-idle":
            return "\u672A\u542F\u7528\u9886VIP\u63D2\u4EF6\uFF0C\u4E0D\u4ECB\u5165";
          case "skip-unsupported":
          default:
            return "\u7248\u672C\u4E0D\u652F\u6301\uFF0C\u4E0D\u4ECB\u5165";
        }
      };
      const optionRow = function(row) {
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
            onClick: function() {
              choose(row, sec);
            }
          }, text));
        }
        return h("div", { style: ROW_STYLE }, [
          h("span", { style: LABEL_STYLE }, row.label),
          h("div", { role: "radiogroup", "aria-label": row.label, style: "display:flex;gap:6px;flex:0 0 auto;" }, btns)
        ]);
      };
      const autoStartLockRow = function() {
        return h("div", { style: ROW_STYLE }, [
          h("span", { style: LABEL_STYLE }, "\u9501\u5B9A\u81EA\u542F\u52A8\u65B9\u5F0F"),
          h(EchoSelect, {
            modelValue: options.value.autoStartLock,
            options: AUTO_START_LOCK_OPTIONS,
            ariaLabel: "\u9501\u5B9A\u81EA\u542F\u52A8\u65B9\u5F0F",
            onChange: chooseLock
          })
        ]);
      };
      const lockTrayRow = function() {
        const on = options.value.lockTray === true;
        return h("div", { style: ROW_STYLE }, [
          h("span", { style: LABEL_STYLE }, "\u9501\u5B9A\u540E\u53F0\u9759\u9ED8\u542F\u52A8"),
          h("button", {
            type: "button",
            role: "switch",
            "aria-checked": on ? "true" : "false",
            "aria-label": "\u9501\u5B9A\u540E\u53F0\u9759\u9ED8\u542F\u52A8",
            style: switchStyle(on),
            onClick: function() {
              toggleTray();
            }
          }, [
            h("span", { "aria-hidden": "true", style: knobStyle(on) })
          ])
        ]);
      };
      const statusCell = function(label, value) {
        return h("div", {
          style: "display:flex;gap:6px;min-width:0;align-items:baseline;",
          title: label + "\uFF1A" + value
        }, [
          h("span", { style: "opacity:.6;flex:0 0 auto;" }, label),
          h("span", { style: "min-width:0;overflow-wrap:anywhere;" }, value)
        ]);
      };
      const smallBtn = function(text, onClick) {
        return h("button", {
          type: "button",
          onClick,
          style: "padding:4px 10px;border-radius:8px;border:1px solid rgba(127,127,127,.3);background:transparent;color:inherit;font:inherit;font-size:12px;cursor:pointer;"
        }, text);
      };
      return function() {
        const v = info.value || {};
        const rows = [];
        rows.push(autoStartLockRow());
        rows.push(lockTrayRow());
        for (let i = 0; i < OPTION_ROWS.length; i += 1) rows.push(optionRow(OPTION_ROWS[i]));
        rows.push(h("div", {
          role: "button",
          tabindex: "0",
          "aria-expanded": more.value ? "true" : "false",
          style: "font-size:12px;opacity:.55;padding-top:6px;cursor:pointer;user-select:none;",
          onClick: function() {
            more.value = !more.value;
          },
          onKeydown: function(e) {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              more.value = !more.value;
            }
          }
        }, "\u72B6\u6001\u4FE1\u606F " + (more.value ? "\u25B2" : "\u25BC")));
        if (more.value) {
          rows.push(h("div", {
            style: "display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 18px;font-size:12px;line-height:1.55;opacity:.72;"
          }, [
            statusCell("\u7EC4\u961F\u9886VIP", teamStatusText(v)),
            statusCell("\u6BCF\u65E5\u7B7E\u5230", dailyStatusText(v)),
            statusCell("\u5F53\u524D\u5224\u5B9A", verdictText(v)),
            statusCell("\u4E0A\u6B21\u9000\u51FA", v.quitDate || "\u65E0")
          ]));
          rows.push(h("div", { style: "display:flex;gap:8px;" }, [
            smallBtn("\u91CD\u65B0\u68C0\u67E5", function() {
              load();
            }),
            smallBtn("\u91CD\u7F6E\u8BB0\u5F55", reset)
          ]));
        }
        return h("div", { style: "display:flex;flex-direction:column;gap:8px;" }, rows);
      };
    }
  });
  try {
    ui.settings.define({
      title: "VIP\u9886\u5B8C\u5373\u9000",
      description: PLUGIN_DESCRIPTION,
      component: Panel
    });
  } catch (err) {
  }
}

// echo-boot-guard/src/lifecycle.js
async function bootstrap(ctx) {
  const settings = await loadSettings(ctx);
  const promptSec = settings.promptSec;
  const autoStarted = await readAutoStarted(ctx);
  const stored = await ctx.storage.get(REC_KEY) || {};
  const today = todayKey();
  if (stored.quitDate === today) return;
  if (autoStarted !== true) return;
  let timer = null;
  let stopped = false;
  let pending = false;
  const stop = function() {
    stopped = true;
    pending = false;
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };
  if (typeof ctx.dispose === "function") ctx.dispose(stop);
  const kill = function() {
    stop();
    ctx.storage.set(REC_KEY, { quitDate: today }).catch(function() {
    }).then(function() {
      quitApp(ctx);
    });
  };
  const arm = function() {
    if (pending || stopped) return;
    if (isPlayingNow(ctx)) return;
    pending = true;
    showPrompt(promptSec, function() {
      ctx.storage.set(REC_KEY, { quitDate: today }).catch(function() {
      }).then(function() {
        try {
          ctx.toast.info("\u597D\u7684\uFF0C\u4ECA\u5929\u4E0D\u518D\u81EA\u52A8\u9000\u51FA");
        } catch (e) {
        }
      });
      stop();
    }, kill);
  };
  const check = async function() {
    if (stopped || pending) return;
    const states = await readSigninStates(ctx, beijingDateKey());
    const verdict = decide({
      autoStarted,
      quitDate: stored.quitDate || "",
      today,
      playing: isPlayingNow(ctx),
      teamEnabled: states.teamEnabled,
      teamCompleted: states.teamCompleted,
      dailyEnabled: states.dailyEnabled,
      dailyPending: states.dailyPending
    });
    if (verdict === "quit") arm();
    else if (verdict.indexOf("skip-") === 0) stop();
  };
  await check();
  if (!stopped && !pending) timer = setInterval(check, POLL_MS);
}
function activate(ctx) {
  mountSettings(ctx);
  watchStartupLocks(ctx);
  applyStartupLocks(ctx).catch(function() {
  }).then(function() {
    return bootstrap(ctx);
  }).catch(function() {
  });
}
function deactivate() {
}
export {
  AUTO_START_LOCK_OPTIONS,
  AUTO_START_LOCK_TARGETS,
  DEFAULT_SETTINGS,
  OPTIONS,
  PLUGIN_DESCRIPTION,
  activate,
  applyStartupLocks,
  beijingDateKey,
  dailyStatusText,
  deactivate,
  decide,
  inspect,
  isCreatedTeamFull,
  isDailySigninPending,
  isPlayingNow,
  isTeamCompleted,
  loadSettings,
  lockModeLabel,
  monthSigninText,
  normalizeSettings,
  normalizeTeamStatus,
  persistSettings,
  planStartupLocks,
  readAutoStarted,
  rewardVipType,
  teamRewardText,
  teamStatusText,
  toId,
  todayKey,
  watchStartupLocks
};
