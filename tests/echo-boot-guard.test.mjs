import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const api = await import(
  "data:text/javascript;base64," +
    Buffer.from(await readFile(new URL("../echo-boot-guard/index.js", import.meta.url))).toString("base64"),
);

const source = await readFile(new URL("../echo-boot-guard/index.js", import.meta.url), "utf8");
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
  teamSigned: true,
  dailyEnabled: true,
  dailyPending: false,
};

/** 每个用例只改自己关心的字段 */
const decide = (patch) => api.decide({ ...BASE, ...patch });

test("decide quits only after team signing and daily signin are both done and nothing is playing", () => {
  assert.equal(decide(), "quit");
  assert.equal(decide({ playing: true }), "wait-playing");
  assert.equal(decide({ teamSigned: false }), "wait-team");
  assert.equal(decide({ dailyPending: true }), "wait-daily");
  assert.equal(decide({ quitDate: "2026-12-27" }), "skip-done");
  /* 没启用对应插件时不等待 */
  assert.equal(decide({ teamEnabled: false, teamSigned: false }), "quit");
  assert.equal(decide({ dailyEnabled: false, dailyPending: true }), "quit");
});

test("decide only handles autostart launches and drops old-client fallbacks", () => {
  /* 手动打开：一律不碰 */
  assert.equal(decide({ autoStarted: false }), "skip-manual");
  /* 旧客户端读不到 --autostart 标记：不再兼容，直接不介入（哪怕其它条件全满足） */
  assert.equal(decide({ autoStarted: null }), "skip-unsupported");
  assert.equal(decide({ autoStarted: undefined }), "skip-unsupported");
  /* 手动打开优先于其它等待条件 */
  assert.equal(decide({ autoStarted: false, teamSigned: false, dailyPending: true }), "skip-manual");
});

test("decide works with only one signin plugin installed and steps aside when neither is enabled", () => {
  /* 只装组队：只等组队，已签就退 */
  assert.equal(decide({ dailyEnabled: false, dailyPending: false, teamSigned: true }), "quit");
  assert.equal(decide({ dailyEnabled: false, dailyPending: false, teamSigned: false }), "wait-team");
  /* 只装每日签到：只等每日签到，已完成就退 */
  assert.equal(decide({ teamEnabled: false, teamSigned: false, dailyPending: false }), "quit");
  assert.equal(decide({ teamEnabled: false, teamSigned: false, dailyPending: true }), "wait-daily");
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

test("settings only keep the exit countdown and snap to the nearest preset", () => {
  assert.deepEqual(api.DEFAULT_SETTINGS, { promptSec: 15 });
  assert.deepEqual(Object.keys(api.OPTIONS), ["promptSec"]);
  assert.deepEqual(api.normalizeSettings(null), { promptSec: 15 });
  /* 旧版本遗留的 bootWindowSec / quietSec / pollSec 直接丢弃 */
  assert.deepEqual(
    api.normalizeSettings({ bootWindowSec: 300, quietSec: 30, promptSec: 5, pollSec: 10 }),
    { promptSec: 5 },
  );
  assert.deepEqual(api.normalizeSettings({ promptSec: 1 }), { promptSec: 3 });
  assert.deepEqual(api.normalizeSettings({ promptSec: 99 }), { promptSec: 15 });
  assert.equal(source.match(/label: "退出倒计时"/g).length, 1);
  assert.doesNotMatch(source, /启动后等待窗口|退出前静默等待|三个时间/);
});

test("period ids and week keys keep the signing check stable", () => {
  assert.equal(api.toId("306"), "306");
  assert.equal(api.toId(306), "306");
  assert.equal(api.toId({ value: "306" }), "306");
  assert.equal(api.toId({ periodId: 306 }), "306");
  assert.equal(api.toId({}), "");
  assert.equal(api.toId(null), "");

  assert.equal(api.weekKey(new Date(2026, 10, 29)), "2026-11-25"); // 周日 → 本周三
  assert.equal(api.weekKey(new Date(2026, 10, 25)), "2026-11-25");
  assert.equal(api.isSignedThisPeriod("306", { id: "", week: "" }, "2026-11-25"), false);
  assert.equal(api.isSignedThisPeriod("306", { id: "306", week: "2026-11-18" }, "2026-11-25"), false);
  assert.equal(api.isSignedThisPeriod("306", { id: "306", week: "2026-11-25" }, "2026-11-25"), true);
  assert.equal(api.isSignedThisPeriod("307", { id: "306", week: "2026-11-18" }, "2026-11-25"), true);
});

test("beijingDateKey follows the Beijing calendar day", () => {
  assert.equal(api.beijingDateKey(new Date("2026-12-26T15:59:00Z")), "2026-12-26");
  assert.equal(api.beijingDateKey(new Date("2026-12-26T16:30:00Z")), "2026-12-27");
  assert.equal(api.beijingDateKey(new Date("2026-12-27T15:59:59Z")), "2026-12-27");
  assert.equal(api.beijingDateKey(new Date("2026-12-27T16:00:00Z")), "2026-12-28");
});

test("isDailySigninPending only waits when daily-vip-signin is enabled, auto is on and today is not done", () => {
  const today = "2026-12-27";
  assert.equal(api.isDailySigninPending({ enabled: false, today }), false);
  assert.equal(api.isDailySigninPending({ today }), false);
  assert.equal(
    api.isDailySigninPending({ enabled: true, settings: { autoEnabled: false }, record: null, today }),
    false,
  );
  assert.equal(
    api.isDailySigninPending({
      enabled: true,
      settings: { autoEnabled: true },
      record: { date: today, done: true },
      today,
    }),
    false,
  );
  assert.equal(api.isDailySigninPending({ enabled: true, settings: { autoEnabled: true }, record: null, today }), true);
  assert.equal(
    api.isDailySigninPending({ enabled: true, settings: { autoEnabled: true }, record: { date: today, done: false }, today }),
    true,
  );
  assert.equal(
    api.isDailySigninPending({
      enabled: true,
      settings: { autoEnabled: true },
      record: { date: "2026-12-26", done: true },
      today,
    }),
    true,
  );
});

test("settings status is a compact two-column grid with four essential cells", () => {
  assert.match(source, /grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(source, /statusCell\("组队签到"/);
  assert.match(source, /statusCell\("每日签到"/);
  assert.match(source, /statusCell\("当前判定"/);
  assert.match(source, /statusCell\("上次退出"/);
  /* 不再重复显示内部周次与单独的本次启动（已合进当前判定） */
  assert.doesNotMatch(source, /statusCell\("本周起算"|statusCell\("本次启动"/);
  assert.match(source, /title: "VIP领完即退"/);
  assert.match(source, /title\.textContent = "今日已领完"/);
});

test("ensureAutostart keeps auto launch and start minimized on every activation, not just once", async () => {
  async function run(initial) {
    const calls = { auto: 0, min: 0, toast: 0 };
    const ctx = {
      settings: {
        ...initial,
        syncAutoLaunch() { calls.auto += 1; },
        syncStartMinimized() { calls.min += 1; },
      },
      toast: { info() { calls.toast += 1; } },
    };
    const changed = await api.ensureAutostart(ctx);
    return { changed, settings: ctx.settings, calls };
  }

  const bothOff = await run({ autoLaunch: false, startMinimized: false });
  assert.equal(bothOff.changed, true);
  assert.equal(bothOff.settings.autoLaunch, true);
  assert.equal(bothOff.settings.startMinimized, true);
  assert.deepEqual(bothOff.calls, { auto: 1, min: 1, toast: 1 });

  /* 渲染进程缓存值已经是 true 时也要把 sync 发给主进程兜底，但不再重复弹提示 */
  const alreadyOn = await run({ autoLaunch: true, startMinimized: true });
  assert.equal(alreadyOn.changed, false);
  assert.deepEqual(alreadyOn.calls, { auto: 1, min: 1, toast: 0 });

  /* 只被外部关掉后台启动：仍然补回来，不需要任何一次性标记 */
  const onlyMinOff = await run({ autoLaunch: true, startMinimized: false });
  assert.equal(onlyMinOff.changed, true);
  assert.equal(onlyMinOff.settings.startMinimized, true);
  assert.deepEqual(onlyMinOff.calls, { auto: 1, min: 1, toast: 1 });

  assert.doesNotMatch(source, /AUTOSTART_SEEDED_KEY|autostartSeeded|seedAutostart|只做一次/);
  assert.match(readme, /持续把【开机自启动】和【启动时最小化到托盘】保持打开/);
});

test("manifest, README and name reflect VIP领完即退; version requirement is short in description and enforced in requires", () => {
  assert.match(source, new RegExp("\\* VIP领完即退 \\(echo-boot-guard\\) v" + manifest.version.replace(/\./g, "\\.")));
  assert.equal(manifest.name, "VIP领完即退");
  assert.equal(manifest.version, "2.0.0");
  assert.equal(manifest.requires.echoMusicVersion, ">=2.3.4-beta.4");
  assert.match(manifest.description, /自动组队/);
  assert.match(manifest.description, /自动签到/);
  assert.match(manifest.description, /适配 EchoMusic >=2\.3\.4-beta\.4。$/);
  assert.doesNotMatch(manifest.description, /不兼容/);
  assert.doesNotMatch(source, /title: "领完自动退"|aria-label", "领完自动退"/);
  assert.match(readme, /仅适配 EchoMusic 2\.3\.4-beta\.4 及以上/);
  assert.match(readme, /不再兼容旧版本/);
  assert.match(readme, /原名「领完自动退」「开机自启管家」/);
  assert.doesNotMatch(readme, /启动后等待窗口[\s\S]*可选|退出前静默等待[\s\S]*可选/);
});