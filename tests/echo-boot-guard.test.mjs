import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const api = await import(
  "data:text/javascript;base64," +
    Buffer.from(await readFile(new URL("../echo-boot-guard/index.js", import.meta.url))).toString("base64"),
);

/* 行为测试跑构建产物；结构性断言读模块化源码，不再绑定压缩后的 bundle 文本。 */
const SOURCE_FILES = [
  "constants.js", "domain.js", "context.js", "prompt.js", "settings.js", "inspect.js",
  "startup-locks.js", "startup-settings.js", "lifecycle.js", "index.js",
  "ui/echo-select.js", "ui/select.css", "ui/settings-panel.js",
];
const source = (
  await Promise.all(
    SOURCE_FILES.map((file) => readFile(new URL("../echo-boot-guard/src/" + file, import.meta.url), "utf8")),
  )
).join("\n");
const bundle = await readFile(new URL("../echo-boot-guard/index.js", import.meta.url), "utf8");
const readme = await readFile(new URL("../echo-boot-guard/README.md", import.meta.url), "utf8");
const manifest = JSON.parse(
  await readFile(new URL("../echo-boot-guard/manifest.json", import.meta.url), "utf8"),
);

const BASE = {
  autoStarted: true,
  quitDate: "",
  today: "2026-12-27",
  playing: false,
  teamEnabled: true,
  teamCompleted: true,
  dailyEnabled: true,
  dailyPending: false,
};

/** 每个用例只改自己关心的字段 */
const decide = (patch) => api.decide({ ...BASE, ...patch });

test("decide quits only after team completion and daily signin are both done and nothing is playing", () => {
  assert.equal(decide(), "quit");
  assert.equal(decide({ playing: true }), "wait-playing");
  assert.equal(decide({ teamCompleted: false }), "wait-team");
  assert.equal(decide({ dailyPending: true }), "wait-daily");
  assert.equal(decide({ quitDate: "2026-12-27" }), "skip-done");
  /* 没启用对应插件时不等待 */
  assert.equal(decide({ teamEnabled: false, teamCompleted: false }), "quit");
  assert.equal(decide({ dailyEnabled: false, dailyPending: true }), "quit");
});

test("decide only handles autostart launches and drops old-client fallbacks", () => {
  /* 手动打开：一律不碰 */
  assert.equal(decide({ autoStarted: false }), "skip-manual");
  /* 旧客户端读不到 --autostart 标记：不再兼容，直接不介入（哪怕其它条件全满足） */
  assert.equal(decide({ autoStarted: null }), "skip-unsupported");
  assert.equal(decide({ autoStarted: undefined }), "skip-unsupported");
  /* 手动打开优先于其它等待条件 */
  assert.equal(decide({ autoStarted: false, teamCompleted: false, dailyPending: true }), "skip-manual");
});

test("decide works with only one VIP plugin installed and steps aside when neither is enabled", () => {
  /* 只装组队领VIP：只等真实入队，本期已入队就退 */
  assert.equal(decide({ dailyEnabled: false, dailyPending: false, teamCompleted: true }), "quit");
  assert.equal(decide({ dailyEnabled: false, dailyPending: false, teamCompleted: false }), "wait-team");
  /* 只装每日签到：只等每日签到，已完成就退 */
  assert.equal(decide({ teamEnabled: false, teamCompleted: false, dailyPending: false }), "quit");
  assert.equal(decide({ teamEnabled: false, teamCompleted: false, dailyPending: true }), "wait-daily");
  /* 两个都没装 / 都被停用：不介入，直接跳过，不会一开机就退出 */
  assert.equal(decide({ teamEnabled: false, dailyEnabled: false }), "skip-idle");
  assert.equal(decide({ teamEnabled: false, dailyEnabled: false, quitDate: "2026-12-27" }), "skip-idle");
});

test("settings verdict explains when no signin plugin is enabled", () => {
  assert.match(source, /if \(!state\.teamEnabled && !state\.dailyEnabled\) return "skip-idle";/);
  assert.match(source, /case "skip-idle": return "未启用领VIP插件，不介入";/);
});

test("readAutoStarted only trusts the client-declared --autostart marker", async () => {
  const ctxWith = (info) => ({ electron: { system: { getBootInfo: async () => info } } });
  assert.equal(await api.readAutoStarted(ctxWith({ uptimeSec: 123, autoStartArgSupported: true, autoStarted: true })), true);
  assert.equal(await api.readAutoStarted(ctxWith({ uptimeSec: 123, autoStartArgSupported: true, autoStarted: false })), false);
  /* 旧版客户端没有字段 / 平台不支持：不猜，直接 null */
  assert.equal(await api.readAutoStarted(ctxWith({ uptimeSec: 123 })), null);
  assert.equal(await api.readAutoStarted(ctxWith({ uptimeSec: 123, autoStartArgSupported: false, autoStarted: false })), null);
  assert.equal(await api.readAutoStarted({}), null);
  /* 接口抛错也按读不到处理 */
  assert.equal(
    await api.readAutoStarted({ electron: { system: { getBootInfo: async () => { throw new Error("boom"); } } } }),
    null,
  );
});

test("bootstrap has no time-window guessing and arms the countdown as soon as both plugins are done", () => {
  assert.doesNotMatch(source, /skip-disabled/);
  assert.doesNotMatch(source, /bootWindowSec|quietSec|resolveDeadline|uptimeMs|BOOT_WINDOW|QUIET_DEFAULT|expired\(\)/);
  assert.match(source, /if \(stored\.quitDate === today\) return;/);
  assert.match(source, /if \(autoStarted !== true\) return;/);
  assert.match(source, /if \(verdict === "quit"\) arm\(\);/);
  assert.match(source, /else if \(verdict\.indexOf\("skip-"\) === 0\) stop\(\);/);
  assert.match(source, /timer = setInterval\(check, POLL_MS\);/);
  /* 清理函数只登记一次，重试不再累积 disposables */
  assert.equal(source.match(/ctx\.dispose\(stop\)/g).length, 1);
  assert.equal(source.match(/ctx\.dispose\(function/g), null);
  /* 不再有旧版兼容代码 */
  assert.doesNotMatch(source, /readLaunchInfo|readBootInfo|bootUptimeSec|inBootWindow|uptimeOverride|__setUptime|skip-uptime/);
  assert.match(source, /readSigninStates\(ctx, beijingDateKey\(\)\)/);
  assert.match(source, /if \(!info \|\| info\.autoStartArgSupported !== true \|\| typeof info\.autoStarted !== "boolean"\) return null;/);
});

test("settings default to fully locked on first enable, preserve saved values, and fall back safely", () => {
  assert.deepEqual(api.DEFAULT_SETTINGS, { promptSec: 5, autoStartLock: "both", lockTray: true });
  assert.deepEqual(Object.keys(api.OPTIONS), ["promptSec", "autoStartLock"]);
  assert.deepEqual(api.OPTIONS.autoStartLock, ["none", "login", "daily", "both"]);
  const lockLabels = api.AUTO_START_LOCK_OPTIONS.map((option) => option.label);
  assert.deepEqual(lockLabels, ["跟随客户端设置", "仅开机自启动", "仅每日定时启动", "开机与定时都启用"]);
  /* 外层设置项已写「锁定自启动方式」，选项内不再重复「锁定」 */
  assert.ok(lockLabels.every((label) => !label.includes("锁定")));
  /* 首次启用：没有保存过设置 -> 默认全部锁定 */
  assert.deepEqual(api.normalizeSettings(null), { promptSec: 5, autoStartLock: "both", lockTray: true });
  assert.deepEqual(api.normalizeSettings(undefined), { promptSec: 5, autoStartLock: "both", lockTray: true });
  /* 旧版本只存过倒计时：不是首次启用，保持不锁定，不能升级后突然强制锁定 */
  assert.deepEqual(api.normalizeSettings({}), { promptSec: 5, autoStartLock: "none", lockTray: false });
  /* 旧版本遗留的 bootWindowSec / quietSec / pollSec 直接丢弃 */
  assert.deepEqual(
    api.normalizeSettings({ bootWindowSec: 300, quietSec: 30, promptSec: 5, pollSec: 10 }),
    { promptSec: 5, autoStartLock: "none", lockTray: false },
  );
  assert.deepEqual(api.normalizeSettings({ promptSec: 1 }), { promptSec: 3, autoStartLock: "none", lockTray: false });
  assert.deepEqual(api.normalizeSettings({ promptSec: 99 }), { promptSec: 15, autoStartLock: "none", lockTray: false });
  /* 新设置：合法值保留，非法值回落到「跟随客户端设置」/关闭 */
  assert.deepEqual(
    api.normalizeSettings({ promptSec: 10, autoStartLock: "daily", lockTray: true }),
    { promptSec: 10, autoStartLock: "daily", lockTray: true },
  );
  assert.equal(api.normalizeSettings({ autoStartLock: "Login" }).autoStartLock, "none");
  assert.equal(api.normalizeSettings({ autoStartLock: "off" }).autoStartLock, "none");
  assert.equal(api.normalizeSettings({ lockTray: "true" }).lockTray, false);
  assert.equal(api.normalizeSettings({ lockTray: 1 }).lockTray, false);
  /* 已经保存过的「跟随客户端设置/关」必须原样保留，不能在下次启动被默认值覆盖 */
  assert.deepEqual(
    api.normalizeSettings({ promptSec: 3, autoStartLock: "none", lockTray: false }),
    { promptSec: 3, autoStartLock: "none", lockTray: false },
  );
  assert.equal(source.match(/label: "退出倒计时"/g).length, 1);
  assert.doesNotMatch(source, /启动后等待窗口|退出前静默等待|三个时间/);
});

test("team completion only trusts auto-team-vip's real joined state for the current period", () => {
  assert.equal(api.toId("306"), "306");
  assert.equal(api.toId(306), "306");
  assert.equal(api.toId({ value: "306" }), "306");
  assert.equal(api.toId({ periodId: 306 }), "306");
  assert.equal(api.toId({}), "");
  assert.equal(api.toId(null), "");
  assert.equal(api.weekKey, undefined);
  assert.equal(api.isSignedThisPeriod, undefined);

  const status = {
    version: 1,
    periodId: 318,
    targetMembers: 3,
    joined: false,
    joinedCode: "",
    joinedMemberCount: 0,
    joinedVipDesc: "",
    created: true,
    createdCode: "ABC",
    createdMemberCount: 1,
    updatedAt: 1798464000000,
  };
  const normalized = api.normalizeTeamStatus(status);
  assert.equal(normalized.periodId, "318");
  assert.equal(normalized.joined, false);
  assert.equal(normalized.created, true);
  assert.equal(normalized.createdMemberCount, 1);
  assert.equal(normalized.joinedMemberCount, 0);
  assert.equal("updatedAt" in normalized, false);
  assert.equal(api.isTeamCompleted(status, "318"), false);
  assert.equal(api.isTeamCompleted({ ...status, joined: true, joinedCode: "XYZ", joinedMemberCount: 3 }, "318"), true);
  /* 自建队满员只用于展示与奖励；是否“该退出”仍沿用 auto-team-vip 的已加入完成口径 */
  assert.equal(api.isCreatedTeamFull(status), false);
  assert.equal(api.isCreatedTeamFull({ ...status, createdMemberCount: 3 }), true);
  assert.equal(api.isCreatedTeamFull({ ...status, created: false, createdMemberCount: 3 }), false);
  assert.equal(api.isTeamCompleted({ ...status, createdMemberCount: 3, createdVipDesc: "获得7天VIP" }, "318"), false);
  /* 过期期次、缺失状态、脏数据都不能当成本期已完成 */
  assert.equal(api.isTeamCompleted({ ...status, joined: true, joinedCode: "XYZ" }, "319"), false);
  assert.equal(api.isTeamCompleted({ ...status, joined: true, joinedCode: "XYZ" }, ""), false);
  assert.equal(api.isTeamCompleted(null, "318"), false);
  assert.equal(api.isTeamCompleted({ joined: true }, "318"), false);
  assert.equal(api.normalizeTeamStatus({ periodId: {}, joined: true }), null);
  /* 数值字段收敛，避免坏数据污染面板 */
  const dirty = api.normalizeTeamStatus({
    periodId: 318,
    targetMembers: 3,
    joined: "true",
    joinedMemberCount: 999,
    created: 1,
    createdMemberCount: -5,
    joinedCode: 123,
  });
  assert.deepEqual(dirty, {
    periodId: "318",
    targetMembers: 3,
    joined: false,
    joinedCode: "",
    joinedMemberCount: 3,
    joinedVipDesc: "",
    created: false,
    createdCode: "",
    createdMemberCount: 0,
    createdVipDesc: "",
  });
});

test("team status copy shows VIP type and days from vipDesc, merges same-type durations and never writes 总获得", () => {
  const base = {
    teamPluginEnabled: true,
    teamAutoEnabled: true,
    traceId: "318",
    teamStatus: {
      periodId: "318",
      targetMembers: 3,
      joined: false,
      joinedCode: "",
      joinedMemberCount: 0,
      joinedVipDesc: "",
      created: true,
      createdCode: "CR34",
      createdMemberCount: 1,
      createdVipDesc: "获得7天VIP",
    },
  };
  const withStatus = (patch) => ({ ...base, teamStatus: { ...base.teamStatus, ...patch } });
  assert.equal(api.teamStatusText(null), "未启用");
  assert.equal(api.teamStatusText({ ...base, teamPluginEnabled: false }), "未启用");
  assert.equal(api.teamStatusText({ ...base, teamAutoEnabled: false }), "未开启自动组队");
  assert.equal(api.teamStatusText({ ...base, teamStatus: null }), "未加入");
  assert.equal(api.teamStatusText(base), "未加入", "自建队未满员不计奖励");
  assert.equal(api.teamStatusText(withStatus({ createdMemberCount: 2 })), "未加入");
  assert.equal(api.teamStatusText(withStatus({ createdMemberCount: 3 })), "自建队已满员 · 获得 7天畅听VIP", "保留天数并把通用 VIP 归一为活动奖品类型");
  assert.equal(
    api.teamStatusText(withStatus({ joined: true, joinedMemberCount: 3, joinedVipDesc: "获得3天VIP" })),
    "已加入 · 获得 3天畅听VIP",
  );
  assert.equal(
    api.teamStatusText(withStatus({
      joined: true, joinedMemberCount: 3, joinedVipDesc: "获得3天VIP", createdMemberCount: 2, createdVipDesc: "获得7天VIP",
    })),
    "已加入 · 获得 3天畅听VIP",
    "自建队没满时只算已加入的那份",
  );
  assert.equal(
    api.teamStatusText(withStatus({
      joined: true, joinedMemberCount: 3, joinedVipDesc: "获得3天VIP", createdMemberCount: 3, createdVipDesc: "获得4天VIP",
    })),
    "已加入 · 自建队已满员 · 获得 7天畅听VIP",
    "两份奖励同类型时合并天数，不重复写类型",
  );
  assert.equal(
    api.teamStatusText(withStatus({
      joined: true, joinedMemberCount: 3, joinedVipDesc: "获得3天VIP", createdMemberCount: 3, createdVipDesc: "",
    })),
    "已加入 · 自建队已满员 · 获得 3天畅听VIP",
    "旧快照没有 createdVipDesc 时只显示已读到的那份，不猜自建队奖励",
  );
  assert.equal(
    api.teamStatusText(withStatus({
      joined: false, joinedMemberCount: 0, joinedVipDesc: "", createdMemberCount: 3, createdVipDesc: "获得4天VIP",
    })),
    "自建队已满员 · 获得 4天畅听VIP",
  );
  assert.equal(
    api.teamStatusText(withStatus({
      joined: true, joinedMemberCount: 3, joinedVipDesc: "获得3天概念VIP", createdMemberCount: 3, createdVipDesc: "获得4天svip",
    })),
    "已加入 · 自建队已满员 · 获得 7天概念VIP",
    "接口明确写了概念版类型时以接口为准，并合并同类型天数",
  );
  assert.equal(
    api.teamStatusText(withStatus({
      joined: true, joinedMemberCount: 3, joinedVipDesc: "获得3天svip", createdMemberCount: 3, createdVipDesc: "获得4天TVIP",
    })),
    "已加入 · 自建队已满员 · 获得 3天概念VIP、4天畅听VIP",
    "两种类型都出现时按领取顺序分别显示类型与天数",
  );
  assert.equal(
    api.teamStatusText(withStatus({
      joined: true, joinedMemberCount: 3, joinedVipDesc: "升级奖励", createdMemberCount: 3, createdVipDesc: "升级奖励",
    })),
    "已加入 · 自建队已满员 · 获得 升级奖励",
    "非 VIP 描述去重后回退原文",
  );
  assert.equal(
    api.teamStatusText(withStatus({
      joined: true, joinedMemberCount: 3, joinedVipDesc: "获得3天VIP", createdMemberCount: 3, createdVipDesc: "升级奖励",
    })),
    "已加入 · 自建队已满员 · 获得 3天畅听VIP、升级奖励",
  );
  assert.equal(
    api.teamStatusText(withStatus({ periodId: "317", joined: true, joinedMemberCount: 3, joinedVipDesc: "获得3天VIP" })),
    "未加入",
    "过期期次不展示状态或奖励",
  );
  const texts = [
    api.teamStatusText(withStatus({ createdMemberCount: 3 })),
    api.teamStatusText(withStatus({ joined: true, joinedMemberCount: 3, joinedVipDesc: "获得3天VIP", createdMemberCount: 3, createdVipDesc: "获得4天VIP" })),
  ];
  for (const text of texts) {
    assert.doesNotMatch(text, /签|期次|本期|人|\d\/\d|总/);
    assert.match(text, /VIP/);
    assert.match(text, /\d+天/);
  }
  assert.equal(api.teamRewardText(withStatus({ createdMemberCount: 3 })), "7天畅听VIP");
  assert.equal(api.teamRewardText(base), "");
  assert.equal(api.rewardVipType("获得3天VIP"), "畅听VIP");
  assert.equal(api.rewardVipType("获得7天畅听VIP"), "畅听VIP");
  assert.equal(api.rewardVipType("svip"), "概念VIP");
  assert.equal(api.rewardVipType("tvip"), "畅听VIP");
  assert.equal(api.rewardVipType("升级奖励"), "升级奖励");
  assert.equal(api.rewardVipType(""), "");
});

test("inspect only waits for auto-team-vip when its plugin is enabled, auto mode is on, and the current period is really joined", async () => {
  const baseKv = {
    "plugins:enabled": { "auto-team-vip": true },
    "plugin:auto-team-vip:settings": { autoEnabled: true },
    "plugin:auto-team-vip:lastPeriodId": "318",
    "plugin:auto-team-vip:teamStatus": {
      version: 1,
      periodId: "318",
      targetMembers: 3,
      joined: false,
      joinedCode: "",
      joinedMemberCount: 0,
      joinedVipDesc: "",
      created: false,
      createdCode: "",
      createdMemberCount: 0,
      updatedAt: 1798464000000,
    },
  };
  const ctxWith = (overrides = {}) => {
    const kv = { ...baseKv, ...overrides };
    return {
      storage: { get: async () => null },
      electron: {
        system: { getBootInfo: async () => ({ uptimeSec: 10, autoStartArgSupported: true, autoStarted: true }) },
        storage: { getKv: async (key) => kv[key] },
      },
    };
  };
  const notJoined = await api.inspect(ctxWith());
  assert.equal(notJoined.traceId, "318");
  assert.equal(notJoined.teamPluginEnabled, true);
  assert.equal(notJoined.teamAutoEnabled, true);
  assert.equal(notJoined.teamEnabled, true);
  assert.equal(notJoined.teamStatus.periodId, "318");
  assert.equal(notJoined.teamCompleted, false);
  assert.equal(notJoined.verdict, "wait-team");

  const joined = { ...baseKv["plugin:auto-team-vip:teamStatus"], joined: true, joinedCode: "XYZ", joinedMemberCount: 3 };
  const completed = await api.inspect(ctxWith({ "plugin:auto-team-vip:teamStatus": joined }));
  assert.equal(completed.teamCompleted, true);
  assert.equal(completed.verdict, "quit");

  /* 过期状态、缺状态、脏 periodId 都不能放行 */
  assert.equal((await api.inspect(ctxWith({ "plugin:auto-team-vip:teamStatus": { ...joined, periodId: "317" } }))).verdict, "wait-team");
  assert.equal((await api.inspect(ctxWith({ "plugin:auto-team-vip:teamStatus": undefined }))).verdict, "wait-team");
  assert.equal((await api.inspect(ctxWith({ "plugin:auto-team-vip:lastPeriodId": { bad: true } }))).verdict, "wait-team");

  /* 用户自己关了自动组队 / 插件停用：不等待 */
  const autoOff = await api.inspect(ctxWith({ "plugin:auto-team-vip:settings": { autoEnabled: false } }));
  assert.equal(autoOff.teamPluginEnabled, true);
  assert.equal(autoOff.teamAutoEnabled, false);
  assert.equal(autoOff.teamEnabled, false);
  assert.equal(autoOff.teamCompleted, true);
  assert.equal(autoOff.verdict, "skip-idle");
  assert.equal(autoOff.teamStatus.joined, false);
  const pluginOff = await api.inspect(ctxWith({ "plugins:enabled": { "auto-team-vip": false } }));
  assert.equal(pluginOff.teamEnabled, false);
  assert.equal(pluginOff.traceId, "");
  assert.equal(pluginOff.teamStatus, null);
  assert.equal(pluginOff.verdict, "skip-idle");
});

test("beijingDateKey follows the Beijing calendar day", () => {
  assert.equal(api.beijingDateKey(new Date("2026-12-26T15:59:00Z")), "2026-12-26");
  assert.equal(api.beijingDateKey(new Date("2026-12-26T16:30:00Z")), "2026-12-27");
  assert.equal(api.beijingDateKey(new Date("2026-12-27T15:59:59Z")), "2026-12-27");
  assert.equal(api.beijingDateKey(new Date("2026-12-27T16:00:00Z")), "2026-12-28");
});

test("isDailySigninPending waits whenever daily-vip-signin is enabled and today is not done, ignoring removed old toggles", () => {
  const today = "2026-12-27";
  assert.equal(api.isDailySigninPending({ enabled: false, today }), false);
  assert.equal(api.isDailySigninPending({ today }), false);
  /* 旧版本可能遗留 autoEnabled=false 的 KV；v1.2.0 已固定自动领取，管家必须继续等待而不是早退 */
  assert.equal(
    api.isDailySigninPending({ enabled: true, settings: { autoEnabled: false }, record: null, today }),
    true,
  );
  assert.equal(
    api.isDailySigninPending({ enabled: true, record: { date: today, done: true }, today }),
    false,
  );
  assert.equal(api.isDailySigninPending({ enabled: true, record: null, today }), true);
  assert.equal(api.isDailySigninPending({ enabled: true, record: { date: today, done: false }, today }), true);
  assert.equal(api.isDailySigninPending({ enabled: true, record: { date: "2026-12-26", done: true }, today }), true);
});

test("monthSigninText shows VIP types and days from the persisted summary and never writes 总", () => {
  const base = {
    dailyEnabled: true,
    currentMonth: "2026-12",
    monthSummary: { month: "2026-12", days: 6, types: ["畅听VIP", "概念VIP"], text: "本月已领取 6 天（畅听VIP、概念VIP）", error: "", updatedAt: 1 },
  };
  assert.equal(api.monthSigninText(null), "未启用");
  assert.equal(api.monthSigninText({ ...base, dailyEnabled: false }), "未启用");
  assert.equal(api.monthSigninText({ ...base, monthSummary: null }), "暂无");
  assert.equal(api.monthSigninText({ ...base, monthSummary: { ...base.monthSummary, month: "2026-11" } }), "暂无");
  assert.equal(api.monthSigninText({ ...base, monthSummary: { ...base.monthSummary, error: "未登录" } }), "未登录");
  assert.equal(api.monthSigninText({ ...base, monthSummary: { ...base.monthSummary, error: "timeout" } }), "查询失败");
  assert.equal(api.monthSigninText(base), "本月已领取 6 天（畅听VIP、概念VIP）");
  assert.equal(api.monthSigninText({ ...base, monthSummary: { ...base.monthSummary, types: ["概念VIP", "概念VIP", ""] } }), "本月已领取 6 天（概念VIP）");
  assert.equal(api.monthSigninText({ ...base, monthSummary: { month: "2026-12", days: 6, text: "本月已领取 6 天", error: "" } }), "本月已领取 6 天", "旧摘要没有类型时保留天数");
  assert.equal(api.monthSigninText({ ...base, monthSummary: { month: "2026-12", days: 0, text: "", error: "" } }), "本月已领取 0 天");
  assert.equal(api.monthSigninText({ ...base, monthSummary: { month: "2026-12", days: 5, types: [], text: "", error: "" } }), "本月已领取 5 天");
  assert.equal(api.monthSigninText({ ...base, monthSummary: { month: "2026-12", days: 6, types: ["畅听VIP"], text: "" } }), "本月已领取 6 天（畅听VIP）");
  assert.equal(api.monthSigninText({
    ...base,
    monthSummary: { ...base.monthSummary, byType: [{ type: "畅听VIP", days: 2 }, { type: "概念VIP", days: 4 }] },
  }), "本月已领取 2天畅听VIP、4天概念VIP", "按月领取记录应按 VIP 类型分别展示天数");
});

test("dailyStatusText puts monthly VIP types right after today's result in the same cell", () => {
  const base = {
    dailyEnabled: true,
    dailyPending: false,
    currentMonth: "2026-12",
    monthSummary: { month: "2026-12", days: 6, types: ["畅听VIP", "概念VIP"], text: "本月已领取 6 天（畅听VIP、概念VIP）", error: "", updatedAt: 1 },
  };
  assert.equal(api.dailyStatusText(null), "未启用");
  assert.equal(api.dailyStatusText({ ...base, dailyEnabled: false }), "未启用");
  assert.equal(api.dailyStatusText(base), "今日已完成 · 本月已领取 6 天（畅听VIP、概念VIP）");
  assert.equal(api.dailyStatusText({ ...base, dailyPending: true }), "今日未完成 · 本月已领取 6 天（畅听VIP、概念VIP）");
  assert.equal(api.dailyStatusText({ ...base, monthSummary: { ...base.monthSummary, month: "2026-11" } }), "今日已完成 · 暂无");
  assert.equal(api.dailyStatusText({ ...base, monthSummary: { ...base.monthSummary, error: "未登录" } }), "今日已完成 · 未登录");
  assert.equal(api.dailyStatusText({ ...base, monthSummary: { ...base.monthSummary, error: "timeout" } }), "今日已完成 · 查询失败");
});

test("inspect reads daily monthSummary written by daily-vip-signin v1.2.2 and never reports a stale month", async () => {
  const today = api.beijingDateKey();
  const month = today.slice(0, 7);
  const mk = (kv) => ({
    storage: { get: async () => null },
    electron: {
      system: { getBootInfo: async () => ({ autoStartArgSupported: true, autoStarted: false }) },
      storage: { getKv: async (key) => kv[key] },
    },
  });
  const baseKv = {
    "plugins:enabled": { "daily-vip-signin": true },
    "plugin:daily-vip-signin:record": { date: today, done: true },
    "plugin:daily-vip-signin:monthSummary": {
      month, days: 7, types: ["畅听VIP", "概念VIP"],
      byType: [{ type: "畅听VIP", days: 2 }, { type: "概念VIP", days: 5 }],
      text: "本月已领取 7 天（畅听VIP、概念VIP）", error: "", updatedAt: 1,
    },
  };
  const ok = await api.inspect(mk(baseKv));
  assert.equal(ok.dailyEnabled, true);
  assert.equal(ok.dailyPending, false);
  assert.equal(ok.currentMonth, month);
  assert.equal(ok.monthSummary.days, 7);
  assert.equal(api.monthSigninText(ok), "本月已领取 2天畅听VIP、5天概念VIP");
  assert.equal(api.dailyStatusText(ok), "今日已完成 · 本月已领取 2天畅听VIP、5天概念VIP");

  const stale = await api.inspect(mk({
    ...baseKv,
    "plugin:daily-vip-signin:monthSummary": { ...baseKv["plugin:daily-vip-signin:monthSummary"], month: "2000-01" },
  }));
  assert.equal(api.monthSigninText(stale), "暂无");

  const off = await api.inspect(mk({
    "plugins:enabled": { "daily-vip-signin": false },
    "plugin:daily-vip-signin:monthSummary": baseKv["plugin:daily-vip-signin:monthSummary"],
  }));
  assert.equal(api.monthSigninText(off), "未启用");
});

test("inspect treats daily-vip-signin autoSignEnabled=false as disabled for waiting and status text", async () => {
  const today = api.beijingDateKey();
  const month = today.slice(0, 7);
  const mk = (kv) => ({
    storage: { get: async () => null },
    electron: {
      system: { getBootInfo: async () => ({ autoStartArgSupported: true, autoStarted: true }) },
      storage: { getKv: async (key) => kv[key] },
    },
  });
  const baseKv = {
    "plugins:enabled": { "daily-vip-signin": true },
    "plugin:daily-vip-signin:record": { date: today, done: false },
    "plugin:daily-vip-signin:monthSummary": { month, days: 3, types: ["畅听VIP"], text: "本月已领取 3 天（畅听VIP）", error: "", updatedAt: 1 },
  };
  const switchedOff = await api.inspect(mk({
    ...baseKv,
    "plugin:daily-vip-signin:settings": { autoSignEnabled: false, autoEnabled: true },
  }));
  assert.equal(switchedOff.dailyPluginEnabled, true);
  assert.equal(switchedOff.dailyAutoEnabled, false);
  assert.equal(switchedOff.dailyEnabled, false);
  assert.equal(switchedOff.dailyPending, false);
  assert.equal(switchedOff.verdict, "skip-idle", "开关关闭后管家不应再等待每日签到");
  assert.equal(switchedOff.monthSummary.days, 3, "仍保留上月/当月摘要供查看");
  assert.equal(api.monthSigninText(switchedOff), "已关闭");
  assert.equal(api.dailyStatusText(switchedOff), "已关闭");

  const switchedOn = await api.inspect(mk({
    ...baseKv,
    "plugin:daily-vip-signin:settings": { autoSignEnabled: true },
  }));
  assert.equal(switchedOn.dailyPluginEnabled, true);
  assert.equal(switchedOn.dailyAutoEnabled, true);
  assert.equal(switchedOn.dailyEnabled, true);
  assert.equal(switchedOn.dailyPending, true);
  assert.equal(switchedOn.verdict, "wait-daily");

  const legacySettings = await api.inspect(mk(baseKv));
  assert.equal(legacySettings.dailyEnabled, true, "没有 autoSignEnabled 字段时默认开启");
  assert.equal(legacySettings.verdict, "wait-daily");
});

test("settings status is a compact two-column grid with four essential cells", () => {
  assert.match(source, /grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(source, /statusCell\("组队领VIP", teamStatusText\(v\)\)/);
  assert.match(source, /statusCell\("每日签到", dailyStatusText\(v\)\)/);
  assert.doesNotMatch(source, /statusCell\("当月签到"/);
  assert.match(source, /statusCell\("当前判定"/);
  assert.match(source, /statusCell\("上次退出"/);
  /* 不再重复显示内部周次与单独的本次启动（已合进当前判定） */
  assert.doesNotMatch(source, /statusCell\("本周起算"|statusCell\("本次启动"/);
  /* 不再把组队叫成签到，也不再用 lastPeriodId 冒充签约进度 */
  assert.doesNotMatch(source, /组队签到|本周期已签|本周期未签/);
  assert.match(source, /case "wait-team": return "等组队领VIP";/);
  /* 当月进度紧跟今日结果，不再单开一格 */
  assert.doesNotMatch(source, /const dailyText = function/);
  assert.match(source, /title: "VIP领完即退"/);
  assert.match(source, /title\.textContent = "今日已领完"/);
});

function makeLockCtx(saved, initial = {}, options = {}) {
  const store = new Map([["settings", saved ?? null]]);
  const calls = [];
  const messages = [];
  const settings = {
    autoLaunch: false,
    startMinimized: false,
    dailyLaunch: { enabled: false, time: "08:00" },
    syncAutoLaunch() { calls.push(["auto", this.autoLaunch]); },
    syncStartMinimized() { calls.push(["min", this.startMinimized]); },
    async updateDailyLaunch(patch) {
      calls.push(["daily", patch.enabled]);
      if (options.failDaily) return { ok: false, error: "boom" };
      this.dailyLaunch = { ...this.dailyLaunch, ...patch };
      return { ok: true };
    },
    ...initial,
  };
  if (options.legacy) {
    delete settings.dailyLaunch;
    delete settings.updateDailyLaunch;
  }
  const ctx = {
    settings,
    storage: {
      get: async (key) => store.get(key) ?? null,
      set: async (key, value) => { store.set(key, value); },
    },
    toast: { info(message) { messages.push(message); } },
  };
  return { ctx, settings, calls, messages, store };
}

test("planStartupLocks maps the four lock modes and tray lock to desired settings", () => {
  const idle = { autoLaunch: true, startMinimized: false, dailyLaunch: { enabled: true, time: "08:00" } };
  assert.deepEqual(api.planStartupLocks({ autoStartLock: "none", lockTray: false }, idle, true), {
    mode: "none", unsupported: false, daily: null, autoLaunch: null, tray: null,
  });
  assert.deepEqual(api.planStartupLocks({ autoStartLock: "login" }, idle, true), {
    mode: "login", unsupported: false, daily: false, autoLaunch: null, tray: null,
  });
  assert.deepEqual(api.planStartupLocks({ autoStartLock: "login" }, { autoLaunch: false, dailyLaunch: { enabled: false } }, true), {
    mode: "login", unsupported: false, daily: null, autoLaunch: true, tray: null,
  });
  assert.deepEqual(api.planStartupLocks({ autoStartLock: "daily" }, { autoLaunch: true, dailyLaunch: { enabled: false } }, true), {
    mode: "daily", unsupported: false, daily: true, autoLaunch: false, tray: null,
  });
  assert.deepEqual(api.planStartupLocks({ autoStartLock: "both" }, { autoLaunch: false, dailyLaunch: { enabled: false } }, true), {
    mode: "both", unsupported: false, daily: true, autoLaunch: true, tray: null,
  });
  assert.deepEqual(api.planStartupLocks({ autoStartLock: "none", lockTray: true }, idle, true), {
    mode: "none", unsupported: false, daily: null, autoLaunch: null, tray: true,
  });
  /* 旧客户端没有每日定时启动：锁定为仅开机自启动仍可用，两项含每日定时的锁定明确不支持 */
  assert.deepEqual(api.planStartupLocks({ autoStartLock: "login" }, { autoLaunch: false, startMinimized: true }, false), {
    mode: "login", unsupported: false, daily: null, autoLaunch: true, tray: null,
  });
  assert.deepEqual(api.planStartupLocks({ autoStartLock: "daily" }, { autoLaunch: false, startMinimized: true }, false), {
    mode: "daily", unsupported: true, daily: null, autoLaunch: null, tray: null,
  });
});

test("applyStartupLocks enforces each startup lock and silent-start lock, and does nothing when unlocked/off", async () => {
  /* 锁定为仅开机自启动：关每日定时、开开机自启，按先关定时再开开机自启的顺序 */
  {
    const t = makeLockCtx({ autoStartLock: "login", lockTray: false }, {
      autoLaunch: false, startMinimized: false, dailyLaunch: { enabled: true, time: "17:58" },
    });
    const result = await api.applyStartupLocks(t.ctx);
    assert.equal(result.changed, true);
    assert.equal(t.settings.autoLaunch, true);
    assert.equal(t.settings.dailyLaunch.enabled, false);
    assert.equal(t.settings.dailyLaunch.time, "17:58");
    assert.equal(t.settings.startMinimized, false);
    assert.deepEqual(t.calls, [["daily", false], ["auto", true]]);
    assert.deepEqual(t.messages, ["自启动方式已锁定为仅开机自启动"]);
  }
  /* 锁定为仅每日定时启动 + 锁定后台静默启动：开每日定时、关开机自启、固定最小化到托盘 */
  {
    const t = makeLockCtx({ autoStartLock: "daily", lockTray: true }, {
      autoLaunch: true, startMinimized: false, dailyLaunch: { enabled: false, time: "17:58" },
    });
    const result = await api.applyStartupLocks(t.ctx);
    assert.equal(result.changed, true);
    assert.equal(t.settings.autoLaunch, false);
    assert.equal(t.settings.dailyLaunch.enabled, true);
    assert.equal(t.settings.startMinimized, true);
    assert.deepEqual(t.calls, [["daily", true], ["auto", false], ["min", true]]);
    assert.deepEqual(t.messages, ["自启动方式已锁定为仅每日定时启动，已锁定后台静默启动"]);
  }
  /* 锁定为开机与定时都启用：两项都打开，不碰关闭的后台静默锁定 */
  {
    const t = makeLockCtx({ autoStartLock: "both", lockTray: false }, {
      autoLaunch: false, startMinimized: false, dailyLaunch: { enabled: false, time: "08:00" },
    });
    await api.applyStartupLocks(t.ctx);
    assert.equal(t.settings.autoLaunch, true);
    assert.equal(t.settings.dailyLaunch.enabled, true);
    assert.equal(t.settings.startMinimized, false);
    assert.deepEqual(t.calls, [["daily", true], ["auto", true]]);
  }
  /* 不锁定（跟随客户端设置）+ 锁定后台静默启动关：完全不干预宿主设置，也不发 sync */
  {
    const t = makeLockCtx({ autoStartLock: "none", lockTray: false }, {
      autoLaunch: false, startMinimized: false, dailyLaunch: { enabled: false, time: "08:00" },
    });
    const result = await api.applyStartupLocks(t.ctx);
    assert.equal(result.changed, false);
    assert.equal(t.settings.autoLaunch, false);
    assert.equal(t.settings.dailyLaunch.enabled, false);
    assert.equal(t.settings.startMinimized, false);
    assert.deepEqual(t.calls, []);
    assert.deepEqual(t.messages, []);
  }
  /* 不锁定（跟随客户端设置）+ 锁定后台静默启动开：只固定最小化到托盘 */
  {
    const t = makeLockCtx({ autoStartLock: "none", lockTray: true }, {
      autoLaunch: false, startMinimized: false, dailyLaunch: { enabled: false, time: "08:00" },
    });
    const result = await api.applyStartupLocks(t.ctx);
    assert.equal(result.changed, true);
    assert.equal(t.settings.startMinimized, true);
    assert.equal(t.settings.autoLaunch, false);
    assert.deepEqual(t.calls, [["min", true]]);
    assert.deepEqual(t.messages, ["已锁定后台静默启动"]);
  }
  /* 已符合设定：不重复改值、不重复提示 */
  {
    const t = makeLockCtx({ autoStartLock: "daily", lockTray: true }, {
      autoLaunch: false, startMinimized: true, dailyLaunch: { enabled: true, time: "17:58" },
    });
    const result = await api.applyStartupLocks(t.ctx);
    assert.equal(result.changed, false);
    assert.deepEqual(t.calls, []);
    assert.deepEqual(t.messages, []);
  }
});

test("applyStartupLocks handles daily-update failures and old clients without partial startup changes", async () => {
  {
    const t = makeLockCtx({ autoStartLock: "daily", lockTray: true }, {
      autoLaunch: true, startMinimized: false, dailyLaunch: { enabled: false, time: "08:00" },
    }, { failDaily: true });
    const result = await api.applyStartupLocks(t.ctx);
    assert.equal(result.failed, true);
    assert.equal(t.settings.autoLaunch, true);
    assert.equal(t.settings.dailyLaunch.enabled, false);
    assert.equal(t.settings.startMinimized, false);
    assert.deepEqual(t.calls, [["daily", true]]);
    assert.deepEqual(t.messages, ["更新启动锁定设置失败，请稍后重试"]);
  }
  {
    const t = makeLockCtx({ autoStartLock: "daily", lockTray: true }, {
      autoLaunch: false, startMinimized: true,
    }, { legacy: true });
    const result = await api.applyStartupLocks(t.ctx);
    assert.equal(result.unsupported, true);
    assert.equal(result.failed, false);
    assert.equal(t.settings.autoLaunch, false);
    assert.deepEqual(t.calls, []);
    assert.deepEqual(t.messages, ["当前客户端不支持每日定时启动，无法锁定为该方式"]);
  }
  {
    const t = makeLockCtx({ autoStartLock: "login", lockTray: false }, {
      autoLaunch: false, startMinimized: true,
    }, { legacy: true });
    const result = await api.applyStartupLocks(t.ctx);
    assert.equal(result.unsupported, false);
    assert.equal(t.settings.autoLaunch, true);
    assert.deepEqual(t.calls, [["auto", true]]);
  }
});

test("plugin panel exposes the custom startup-lock dropdown and silent-start-lock switch with no automatic enforcement when unlocked/off", () => {
  assert.match(source, /h\("span", \{ style: LABEL_STYLE \}, "锁定自启动方式"\)/);
  /* 与主程序共享 Select 同款的自定义下拉（触发器 + Teleport 浮层 + listbox/option 语义），不再用原生 select + 内联样式 */
  assert.doesNotMatch(source, /h\("select"|const SELECT_STYLE|<select/);
  assert.match(source, /name: "EchoBootGuardSelect"/);
  assert.match(source, /class: "ebg-select-trigger"/);
  assert.match(source, /role: "combobox"/);
  assert.match(source, /role: "listbox"/);
  assert.match(source, /role: "option"/);
  assert.match(source, /"aria-selected"/);
  assert.match(source, /vue\.Teleport \? h\(vue\.Teleport, \{ to: "body" \}/);
  assert.match(source, /class: "ebg-select-menu"/);
  assert.match(source, /ECHO_SELECT_STYLE_ID = "echo-boot-guard-select-style"/);
  assert.match(source, /h\(EchoSelect, \{/);
  assert.match(source, /options: AUTO_START_LOCK_OPTIONS/);
  assert.match(source, /onChange: chooseLock/);
  assert.match(source, /ensureEchoSelectStyles\(\);/);
  assert.match(source, /"aria-label": props\.ariaLabel/);
  assert.match(source, /h\("span", \{ style: LABEL_STYLE \}, "锁定后台静默启动"\)/);
  assert.match(source, /role: "switch"/);
  assert.match(source, /"aria-label": "锁定后台静默启动"/);
  assert.match(source, /rows\.push\(autoStartLockRow\(\)\);/);
  assert.match(source, /rows\.push\(lockTrayRow\(\)\);/);
  assert.doesNotMatch(source, /ensureAutostart|settings\.autoLaunch !== true/);
  assert.match(source, /vue\.watch\(/);
  assert.match(source, /ctx\.dispose\(stopWatch\)/);
});

test("theme styles use host color variables instead of hard-coded green/white accents", () => {
  assert.doesNotMatch(source, /background:#22c55e/);
  assert.doesNotMatch(source, /on \? "#22c55e"/);
  assert.doesNotMatch(source, /background:#fff;font:inherit;font-weight:600/);
  assert.match(source, /var\(--color-primary,#22c55e\)/);
  assert.match(source, /var\(--color-on-primary,#fff\)/);
  /* 下拉菜单沿用主程序 Select.vue 的完整变量链，不破坏亮/暗主题 */
  assert.match(source, /var\(--floating-accent-text,var\(--color-primary-text,#2bee8b\)\)/);
});

test("persistSettings rolls back stored lock settings and reports failure when startup lock enforcement fails", async () => {
  const previous = { promptSec: 5, autoStartLock: "login", lockTray: false };
  const store = new Map([["settings", previous]]);
  const calls = [];
  const messages = [];
  const settings = {
    autoLaunch: true,
    startMinimized: false,
    dailyLaunch: { enabled: false, time: "08:00" },
    syncAutoLaunch() { calls.push(["auto", this.autoLaunch]); },
    syncStartMinimized() { calls.push(["min", this.startMinimized]); },
    async updateDailyLaunch(patch) {
      calls.push(["daily", patch.enabled]);
      if (patch.enabled === true) return { ok: false, error: "boom" };
      this.dailyLaunch = { ...this.dailyLaunch, ...patch };
      return { ok: true };
    },
  };
  const ctx = {
    settings,
    storage: {
      get: async (key) => store.get(key) ?? null,
      set: async (key, value) => { store.set(key, { ...value }); },
    },
    toast: { info(message) { messages.push(message); } },
  };
  const result = await api.persistSettings(ctx, { promptSec: 5, autoStartLock: "daily", lockTray: false });
  assert.equal(result.ok, false);
  assert.equal(result.error, "apply-failed");
  assert.deepEqual(result.settings, previous);
  assert.deepEqual(store.get("settings"), previous);
  /* 失败时没有部分生效：daily 更新失败前尚未动 autoLaunch/托盘，回滚后运行态仍与旧锁一致 */
  assert.equal(settings.autoLaunch, true);
  assert.equal(settings.dailyLaunch.enabled, false);
  assert.equal(settings.startMinimized, false);
  assert.deepEqual(messages, ["更新启动锁定设置失败，请稍后重试"]);
});

test("persistSettings rolls back and reports unsupported when host lacks daily launch support", async () => {
  const previous = { promptSec: 5, autoStartLock: "none", lockTray: false };
  const store = new Map([["settings", previous]]);
  const messages = [];
  const settings = {
    autoLaunch: false,
    startMinimized: false,
    syncAutoLaunch() {},
    syncStartMinimized() {},
  };
  const ctx = {
    settings,
    storage: {
      get: async (key) => store.get(key) ?? null,
      set: async (key, value) => { store.set(key, { ...value }); },
    },
    toast: { info(message) { messages.push(message); } },
  };
  const result = await api.persistSettings(ctx, { promptSec: 5, autoStartLock: "daily", lockTray: false });
  assert.equal(result.ok, false);
  assert.equal(result.error, "unsupported");
  assert.deepEqual(store.get("settings"), previous);
  assert.equal(settings.autoLaunch, false);
  assert.ok(messages.includes("当前客户端不支持每日定时启动，无法锁定为该方式"));
});

test("modular source is bundled into one self-contained ESM file", () => {
  assert.match(bundle, /name: "EchoBootGuardSelect"/);
  assert.doesNotMatch(bundle, /^import\s/m, "bundle must not leave external imports");
  assert.doesNotMatch(bundle, /from "\.\/src\//, "bundle must be self-contained for plugin loader");
  assert.ok(api.persistSettings && api.loadSettings && api.lockModeLabel, "new testable API is exported");
});

test("manifest description is short user-facing copy kept in sync with the plugin panel; version is enforced in requires", () => {
  assert.match(source, new RegExp("\\* VIP领完即退 \\(echo-boot-guard\\) v" + manifest.version.replace(/\./g, "\\.")));
  assert.equal(manifest.name, "VIP领完即退");
  assert.equal(manifest.version, "2.4.4");
  assert.equal(manifest.requires.echoMusicVersion, ">=2.3.4-beta.4");
  assert.equal(manifest.description, "配合「自动组队领VIP」「自动签到领VIP」：领取完成后自动退出，播放时不打扰。");
  assert.ok(manifest.description.length <= 50, "插件描述保持简短（<=50字）");
  assert.doesNotMatch(manifest.description, /适配|兜底|尊重|后台运行|去重|每日定时/);
  assert.ok(source.includes("const PLUGIN_DESCRIPTION = " + JSON.stringify(manifest.description) + ";"));
  assert.match(source, /description: PLUGIN_DESCRIPTION/);
  assert.doesNotMatch(source, /插件的设置页说明|两种自动启动都没开时默认开启开机自启动/);
  assert.doesNotMatch(manifest.description, /不兼容/);
  assert.doesNotMatch(source, /title: "领完自动退"|aria-label", "领完自动退"/);
  assert.match(readme, /最低支持 EchoMusic 2\.3\.4-beta\.4/);
  assert.match(readme, /与「每日定时启动」的联动只在包含该功能的主程序版本上生效/);
  assert.doesNotMatch(readme, /仅适配 EchoMusic 2\.3\.4-beta\.4 及以上|不再兼容旧版本/);
  assert.match(readme, /原名「领完自动退」「开机自启管家」/);
  assert.doesNotMatch(readme, /启动后等待窗口[\s\S]*可选|退出前静默等待[\s\S]*可选/);
});
