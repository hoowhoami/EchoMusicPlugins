import { OPTIONS, DEFAULT_SETTINGS, LEGACY_LOCK_DEFAULTS } from "./constants.js";


/**
 * 规范化保存的设置：首次启用（null/非对象）返回全部锁定的新默认；
 * 已有保存对象保留原值，缺失或非法字段按旧版兼容默认（不锁定）处理，避免升级后突然加锁；
 * 倒计时取最近的有效档位，其它旧字段丢弃。
 */
export function normalizeSettings(raw) {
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
  out.autoStartLock = OPTIONS.autoStartLock.indexOf(src.autoStartLock) >= 0
    ? src.autoStartLock
    : lockDefaults.autoStartLock;
  out.lockTray = typeof src.lockTray === "boolean" ? src.lockTray : lockDefaults.lockTray;
  return out;
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function dateKey(d) {
  return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
}

/** 返回本地日期 YYYY-MM-DD。 */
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

/**
 * 规范化 auto-team-vip 写入的真实组队状态。
 * periodId 标识所属期次；joined 表示 auto-team-vip 已确认本期加入队伍。
 */
export function normalizeTeamStatus(raw) {
  if (!raw || typeof raw !== "object") return null;
  const periodId = toId(raw);
  if (!periodId) return null;
  const targetRaw = Number(raw.targetMembers);
  const targetMembers = Number.isFinite(targetRaw) && targetRaw > 0 ? Math.min(100, Math.round(targetRaw)) : 0;
  const count = function (value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.min(targetMembers || 100, Math.round(n));
  };
  return {
    periodId: periodId,
    targetMembers: targetMembers,
    joined: raw.joined === true,
    joinedCode: typeof raw.joinedCode === "string" ? raw.joinedCode : "",
    joinedMemberCount: count(raw.joinedMemberCount),
    joinedVipDesc: typeof raw.joinedVipDesc === "string" ? raw.joinedVipDesc : "",
    created: raw.created === true,
    createdCode: typeof raw.createdCode === "string" ? raw.createdCode : "",
    createdMemberCount: count(raw.createdMemberCount),
    createdVipDesc: typeof raw.createdVipDesc === "string" ? raw.createdVipDesc : "",
  };
}

/** 只有“当前期次的真实状态且已加入队伍”才算本期组队领VIP完成；过期状态、旧插件无状态都不算。 */
export function isTeamCompleted(status, currentPeriodId) {
  const st = normalizeTeamStatus(status);
  const pid = toId(currentPeriodId);
  return Boolean(st && pid && st.joined && st.periodId === pid);
}

/** 自建队人数达到目标才算满员；只有满员时才计入自建队奖励。 */
export function isCreatedTeamFull(status) {
  const st = normalizeTeamStatus(status);
  return Boolean(st && st.created && st.targetMembers > 0 && st.createdMemberCount >= st.targetMembers);
}

function cleanRewardDesc(value) {
  return String(value || "").trim().replace(/\s+/g, " ").replace(/^获得\s*/, "");
}

const REWARD_DURATION_RE = /(\d+(?:\.\d+)?)\s*(天|日|小时|时|分钟|分)/;
const REWARD_UNIT_MINUTES = { 天: 1440, 日: 1440, 小时: 60, 时: 60, 分钟: 1, 分: 1 };

function parseRewardDuration(desc) {
  const match = String(desc || "").match(REWARD_DURATION_RE);
  if (!match) return null;
  const amount = Number(match[1]);
  const rawUnit = match[2];
  const unit = rawUnit === "日" ? "天" : rawUnit === "时" ? "小时" : rawUnit === "分" ? "分钟" : rawUnit;
  const minutes = amount * REWARD_UNIT_MINUTES[rawUnit];
  if (!Number.isFinite(amount) || amount <= 0 || !Number.isFinite(minutes)) return null;
  return { amount: amount, unit: unit, minutes: minutes };
}

function formatRewardNumber(value) {
  return String(Number(Number(value).toFixed(2)));
}

function formatRewardMinutes(minutes) {
  if (minutes >= 1440) return formatRewardNumber(minutes / 1440) + "天";
  if (minutes >= 60) return formatRewardNumber(minutes / 60) + "小时";
  return formatRewardNumber(minutes) + "分钟";
}

/**
 * 把接口的 vipDesc 归一成 VIP 类型名。组队活动的奖品是酷狗概念版「畅听VIP」，
 * 接口 vipDesc 往往只写「获得3天VIP」这种通用时长文本，因此未标明类型时按畅听VIP显示；
 * 如果接口明确写了概念VIP / 畅听VIP（或 svip / tvip）则以接口为准。
 */
export function rewardVipType(desc) {
  const cleaned = cleanRewardDesc(desc);
  if (!cleaned) return "";
  if (/概念\s*VIP|svip/i.test(cleaned)) return "概念VIP";
  if (/畅听\s*VIP|tvip/i.test(cleaned)) return "畅听VIP";
  if (/VIP/i.test(cleaned)) return "畅听VIP";
  return cleaned;
}

function currentTeamStatus(input) {
  const s = input || {};
  const st = normalizeTeamStatus(s.teamStatus);
  const pid = toId(s.traceId);
  if (!st || !pid || st.periodId !== pid) return null;
  return st;
}

/** 组队奖励：已加入那份 + 自建队满员后的那份；保留天数/时长并标明 VIP 类型，同类型时长合并。 */
export function teamRewardText(input) {
  const s = input || {};
  if (s.teamPluginEnabled !== true || s.teamAutoEnabled !== true) return "";
  const st = currentTeamStatus(s);
  if (!st) return "";
  const rewards = [];
  const add = function (desc) {
    const cleaned = cleanRewardDesc(desc);
    if (!cleaned) return;
    const type = rewardVipType(desc);
    if (!type) return;
    const isVipType = type === "概念VIP" || type === "畅听VIP";
    const parsed = isVipType ? parseRewardDuration(cleaned) : null;
    let entry = rewards.find(function (item) { return item.type === type; });
    if (!entry) {
      entry = { type: type, minutes: 0, durationCount: 0, rawLabel: cleaned };
      rewards.push(entry);
    }
    if (parsed) {
      entry.minutes += parsed.minutes;
      entry.durationCount += 1;
    }
  };
  if (st.joined) add(st.joinedVipDesc);
  if (isCreatedTeamFull(st)) add(st.createdVipDesc);
  return rewards.map(function (item) {
    if (item.durationCount > 0) return formatRewardMinutes(item.minutes) + item.type;
    return item.rawLabel || item.type;
  }).join("、");
}

/** 状态栏的「组队领VIP」文案：显示状态、VIP 类型与对应天数/时长；不显示人数/进度，也不写“总”。 */
export function teamStatusText(input) {
  const s = input || {};
  if (s.teamPluginEnabled !== true) return "未启用";
  if (s.teamAutoEnabled !== true) return "未开启自动组队";
  const st = currentTeamStatus(s);
  const parts = [];
  if (st && st.joined) parts.push("已加入");
  if (st && isCreatedTeamFull(st)) parts.push("自建队已满员");
  if (!parts.length) parts.push("未加入");
  const reward = teamRewardText(s);
  if (reward) parts.push("获得 " + reward);
  return parts.join(" · ");
}

/**
 * 状态栏的当月签到短语：只展示 daily-vip-signin 持久化的当月摘要，不额外发网络请求。
 * 摘要缺失、月份不是当前北京月、或没有任何有效领取类型/天数时显示「暂无」。
 * 有 byType 时按 VIP 类型分别显示天数，例如「本月已领取 2天畅听VIP、5天概念VIP」；
 * 旧摘要没有 byType 时沿用合计与类型列表，例如「本月已领取 6 天（畅听VIP、概念VIP）」。
 */
export function monthSigninText(input) {
  const s = input || {};
  if (s.dailyPluginEnabled === true && s.dailyEnabled !== true) return "已关闭";
  if (s.dailyEnabled !== true) return "未启用";
  const m = s.monthSummary;
  if (!m || typeof m !== "object") return "暂无";
  if (m.error) return String(m.error) === "未登录" ? "未登录" : "查询失败";
  const month = typeof m.month === "string" ? m.month.trim() : "";
  const currentMonth = typeof s.currentMonth === "string" ? s.currentMonth.trim() : "";
  if (!month || !currentMonth || month !== currentMonth) return "暂无";
  const types = Array.isArray(m.types)
    ? m.types.map(function (item) { return String(item || "").trim(); }).filter(Boolean)
    : [];
  const uniqueTypes = Array.from(new Set(types));
  const byType = Array.isArray(m.byType) ? m.byType : [];
  const partsByType = [];
  for (let i = 0; i < byType.length; i += 1) {
    const item = byType[i] || {};
    const type = String(item.type || "").trim();
    const typeDays = Number(item.days);
    if (type && Number.isFinite(typeDays) && typeDays > 0) {
      partsByType.push(Math.round(typeDays) + "天" + type);
    }
  }
  if (partsByType.length) return "本月已领取 " + partsByType.join("、");
  const days = Number(m.days);
  const hasDays = Number.isFinite(days) && days >= 0;
  if (hasDays) {
    const dayText = "本月已领取 " + Math.round(days) + " 天";
    return uniqueTypes.length ? dayText + "（" + uniqueTypes.join("、") + "）" : dayText;
  }
  if (uniqueTypes.length) return "本月已领取 " + uniqueTypes.join("、");
  const legacyText = typeof m.text === "string" ? m.text.trim() : "";
  if (legacyText) return legacyText;
  return "暂无";
}

/** 状态栏的「每日签到」文案：今日状态 + 本月领取进度放在同一格。 */
export function dailyStatusText(input) {
  const s = input || {};
  if (s.dailyPluginEnabled === true && s.dailyEnabled !== true) return "已关闭";
  if (s.dailyEnabled !== true) return "未启用";
  return (s.dailyPending ? "今日未完成" : "今日已完成") + " · " + monthSigninText(s);
}

/** 纯决策：什么时候该退、什么时候别动（只适配带 --autostart 标记的新客户端） */
export function decide(state) {
  if (state.autoStarted === false) return "skip-manual";
  if (state.autoStarted !== true) return "skip-unsupported";
  if (!state.teamEnabled && !state.dailyEnabled) return "skip-idle";
  if (state.quitDate && state.quitDate === state.today) return "skip-done";
  if (state.playing) return "wait-playing";
  if (state.teamEnabled && !state.teamCompleted) return "wait-team";
  if (state.dailyEnabled && state.dailyPending) return "wait-daily";
  return "quit";
}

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
 * - 今天（北京时间）记录已经是 done=true → 已完成，不用等；
 * - 其它情况（还没跑、跑失败等重试、记录是昨天的）→ 继续等。
 * v1.2.0 起该插件恒为自动签到+升级奖励都领取，已没有可关闭的旧设置项，不再读取 settings。
 */
export function isDailySigninPending(input) {
  const s = input || {};
  if (s.enabled !== true) return false;
  if (s.record && typeof s.record === "object" && s.record.date === s.today && s.record.done === true) return false;
  return true;
}

/** 读取已启用插件与两边真实完成状态（只读内部 KV，不改其他插件） */
