import {
  TRACE_KEY, TEAM_STATUS_KEY, TEAM_SETTINGS_KEY, TEAM_PLUGIN_ID, DAILY_PLUGIN_ID,
  ENABLED_KEY, DAILY_RECORD_KEY, DAILY_MONTH_KEY, DAILY_SETTINGS_KEY,
} from "./constants.js";
import { toId, normalizeTeamStatus, isTeamCompleted, isDailySigninPending } from "./domain.js";

function electronApi(ctx) {
  try {
    if (typeof window !== "undefined" && window.electron) return window.electron;
  } catch (err) {
    /* 访问 window.electron 失败时回退到 ctx.electron */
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


export async function readSigninStates(ctx, today) {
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
  const dailyRecord = dailyEnabled ? await readKvValue(ctx, DAILY_RECORD_KEY) : undefined;
  const dailyMonthSummary = dailyPluginEnabled ? await readKvValue(ctx, DAILY_MONTH_KEY) : undefined;
  return {
    teamPluginEnabled: teamPluginEnabled,
    teamAutoEnabled: teamAutoEnabled,
    teamEnabled: teamEnabled,
    traceId: traceId,
    teamStatus: teamStatus,
    teamCompleted: teamCompleted,
    dailyPluginEnabled: dailyPluginEnabled,
    dailyAutoEnabled: dailyAutoEnabled,
    dailyEnabled: dailyEnabled,
    dailyPending: dailyEnabled
      ? isDailySigninPending({ enabled: true, record: dailyRecord, today: today })
      : false,
    monthSummary: dailyMonthSummary && typeof dailyMonthSummary === "object" ? dailyMonthSummary : null,
    currentMonth: String(today || "").slice(0, 7),
  };
}

export function quitApp(ctx) {
  const api = electronApi(ctx);
  const senders = [];
  if (api && api.ipcRenderer) senders.push(api.ipcRenderer);
  try {
    if (typeof window !== "undefined" && window.electron && window.electron.ipcRenderer) {
      senders.push(window.electron.ipcRenderer);
    }
  } catch (err) {
    /* 访问 window.electron 失败时仍使用已收集的发送通道 */
  }
  for (let i = 0; i < senders.length; i += 1) {
    try {
      senders[i].send("quit-app");
      return true;
    } catch (err) {
      /* 当前发送通道失败时尝试下一个 */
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
