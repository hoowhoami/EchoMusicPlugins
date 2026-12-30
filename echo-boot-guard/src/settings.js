import { SETTINGS_KEY, AUTO_START_LOCK_OPTIONS, AUTO_START_LOCK_TARGETS } from "./constants.js";
import { normalizeSettings } from "./domain.js";

export async function loadSettings(ctx) {
  let saved = null;
  try {
    saved = await ctx.storage.get(SETTINGS_KEY);
  } catch (err) {
    saved = null;
  }
  return normalizeSettings(saved);
}


export function lockModeLabel(mode) {
  for (let i = 0; i < AUTO_START_LOCK_OPTIONS.length; i += 1) {
    if (AUTO_START_LOCK_OPTIONS[i].value === mode) return AUTO_START_LOCK_OPTIONS[i].label;
  }
  return "跟随客户端设置";
}

/**
 * 纯规划：按「锁定自启动方式」与「锁定后台静默启动」算出这次需要改动哪些项。
 * - 跟随客户端设置：autoLaunch / dailyLaunch 都不碰；
 * - 仅开机自启动（锁定）：autoLaunch=true 且 dailyLaunch.enabled=false；
 * - 仅每日定时启动（锁定）：autoLaunch=false 且 dailyLaunch.enabled=true；
 * - 开机与定时都启用（锁定）：autoLaunch=true 且 dailyLaunch.enabled=true；
 * - 锁定后台静默启动开：startMinimized=true；关：不碰。
 * 旧客户端没有每日定时启动（supportsDaily=false）：仅开机自启动仍可用，「仅每日定时启动」「开机与定时都启用」标记 unsupported 且不改启动项。
 */
export function planStartupLocks(settings, state, supportsDaily) {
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
        /* 旧客户端没有每日定时设置，视为已关闭 */
        if (current.dailyLaunch && current.dailyLaunch.enabled === true) plan.unsupported = true;
      }
      if (!plan.unsupported && current.autoLaunch !== target.autoLaunch) plan.autoLaunch = target.autoLaunch;
    }
  }
  if (saved.lockTray === true && current.startMinimized !== true) plan.tray = true;
  return plan;
}
