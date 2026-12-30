/**
 * VIP领完即退 (echo-boot-guard) v2.4.4 — 源码入口（由 esbuild 打包为 echo-boot-guard/index.js）
 *
 * 自启或每日定时启动后，等待本期组队已入队、当天签到与升级奖励都完成，再弹出倒计时卡片；
 * 无操作自动退出，选择「保留」则当天不再打扰。每天最多自动退出一次，播放中不退出。
 * 任一已启用的领 VIP 插件未完成时继续等待。
 *
 * 宿主要求 EchoMusic >= 2.3.4-beta.4（支持 getBootInfo().autoStartArgSupported 与 --autostart）。
 * 只读协作数据：
 *   - 组队：plugin:auto-team-vip:teamStatus，并用 lastPeriodId 校验期次；
 *   - 签到：plugin:daily-vip-signin:record、settings.autoSignEnabled 与 monthSummary。
 *
 * 首次启用（尚无保存设置）默认全部锁定：自启动方式锁定为「开机与定时都启用」，
 * 同时锁定后台静默启动。自动签到关闭时视为未启用，不等待并显示「已关闭」。
 */

export {
  PLUGIN_DESCRIPTION, OPTIONS, AUTO_START_LOCK_OPTIONS, AUTO_START_LOCK_TARGETS, DEFAULT_SETTINGS,
} from "./constants.js";
export {
  normalizeSettings, todayKey, toId, normalizeTeamStatus, isTeamCompleted, isCreatedTeamFull,
  rewardVipType, teamRewardText, teamStatusText, monthSigninText, dailyStatusText, decide, beijingDateKey, isDailySigninPending,
} from "./domain.js";
export { readAutoStarted, isPlayingNow } from "./context.js";
export { loadSettings, lockModeLabel, planStartupLocks } from "./settings.js";
export { inspect } from "./inspect.js";
export { applyStartupLocks, watchStartupLocks } from "./startup-locks.js";
export { persistSettings } from "./startup-settings.js";
export { activate, deactivate } from "./lifecycle.js";
