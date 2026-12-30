/** KV 键、选项与默认值（无依赖） */
export const PLUGIN_DESCRIPTION = "配合「自动组队领VIP」「自动签到领VIP」：领取完成后自动退出，播放时不打扰。";
export const TRACE_KEY = "plugin:auto-team-vip:lastPeriodId";
export const TEAM_STATUS_KEY = "plugin:auto-team-vip:teamStatus";
export const TEAM_SETTINGS_KEY = "plugin:auto-team-vip:settings";
export const TEAM_PLUGIN_ID = "auto-team-vip";
export const DAILY_PLUGIN_ID = "daily-vip-signin";
export const ENABLED_KEY = "plugins:enabled";
export const DAILY_RECORD_KEY = "plugin:daily-vip-signin:record";
export const DAILY_MONTH_KEY = "plugin:daily-vip-signin:monthSummary";
export const DAILY_SETTINGS_KEY = "plugin:daily-vip-signin:settings";
export const REC_KEY = "record";
export const SETTINGS_KEY = "settings";
export const POLL_MS = 5 * 1000;

/** 设置项：退出倒计时（秒）、锁定自启动方式（四档）、锁定后台静默启动（开关） */
export const OPTIONS = {
  promptSec: [3, 5, 10, 15],
  autoStartLock: ["none", "login", "daily", "both"],
};

/** 「锁定自启动方式」下拉选项的展示顺序与文案 */
export const AUTO_START_LOCK_OPTIONS = [
  { value: "none", label: "跟随客户端设置" },
  { value: "login", label: "仅开机自启动" },
  { value: "daily", label: "仅每日定时启动" },
  { value: "both", label: "开机与定时都启用" },
];

/** 各档对应的启动状态（autoLaunch 开机自启 / dailyEnabled 每日定时启动） */
export const AUTO_START_LOCK_TARGETS = {
  none: null,
  login: { autoLaunch: true, dailyEnabled: false },
  daily: { autoLaunch: false, dailyEnabled: true },
  both: { autoLaunch: true, dailyEnabled: true },
};

export const DEFAULT_SETTINGS = {
  promptSec: 5,
  autoStartLock: "both",
  lockTray: true,
};

/** 旧版只保存过倒计时、尚无锁定字段时的兼容默认值：不突然替老用户开启锁定 */
export const LEGACY_LOCK_DEFAULTS = {
  autoStartLock: "none",
  lockTray: false,
};
