// daily-vip-signin 回归测试（v1.3.10：按月摘要 + 更多应用面板 / 自动签到开关 / 统一滚轮选择器的跨天挂机签到时间与 1～60 分钟严格随机区间 / 完整月度记录与签到状态整合 / 时间确认即保存且「此刻」只定位滚轮）。
// 只测无网络、无宿主的纯逻辑与清单契约，不发真实请求。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import * as daily from "../daily-vip-signin/index.js";

test("daily-vip-signin summarizeMonth filters cross-month history and sorts newest first", () => {
  const r = daily.summarizeMonth({
    data: {
      month: "2026-12",
      list: [
        { day: "2026-12-28", vip_type: "tvip" },
        { day: "2026-11-30", vip_type: "svip" },
        { day: "2026-12-29", vip_type: "svip" },
        { date: "2026-12-27" },
      ],
    },
  });
  assert.equal(r.month, "2026-12");
  assert.equal(r.total, 4);
  assert.deepEqual(r.types, ["畅听VIP", "概念VIP", "VIP"]);
  assert.equal(r.days, 3);
  assert.deepEqual(r.byType, [
    { type: "畅听VIP", days: 1 },
    { type: "概念VIP", days: 1 },
    { type: "VIP", days: 1 },
  ]);
  assert.equal(r.text, "本月已领取 3 天（畅听VIP、概念VIP、VIP）");
  assert.match(r.text, /3 天/);
  assert.doesNotMatch(r.text, /总/);
  assert.deepEqual(r.items.map((x) => x.day), ["2026-12-29", "2026-12-28", "2026-12-27"]);
  assert.equal(r.items[0].vipType, "概念VIP");
  assert.equal(r.items[1].vipType, "畅听VIP");
  assert.equal(r.items[2].vipType, "VIP");
});

test("daily-vip-signin summarizeMonth accepts numeric count and rejects empty payloads", () => {
  const n = daily.summarizeMonth({ data: { month: "2026-12", count: 7 } });
  assert.equal(n.items, null);
  assert.equal(n.total, 7);
  assert.equal(n.days, 7);
  assert.deepEqual(n.types, []);
  assert.deepEqual(n.byType, []);
  assert.equal(n.text, "本月已领取 7 天");
  assert.match(n.text, /7 天/);
  assert.doesNotMatch(n.text, /总|VIP/);
  const empty = daily.summarizeMonth(null);
  assert.equal(empty.month, "");
  assert.equal(empty.total, 0);
  assert.deepEqual(empty.types, []);
  assert.equal(empty.text, "");
  assert.equal(daily.summarizeMonth("{not json").total, 0);
});

test("daily-vip-signin buildMonthSummary persists VIP types, text and errors", () => {
  const ok = daily.buildMonthSummary({
    month: "2026-12",
    items: [
      { day: "2026-12-29", vipType: "概念VIP" },
      { day: "2026-12-28", vipType: "畅听VIP" },
      { day: "2026-12-27", vipType: "概念VIP" },
    ],
    total: 3,
    text: "本月已领取 3 天",
    error: "",
  });
  assert.equal(ok.month, "2026-12");
  assert.equal(ok.days, 3);
  assert.deepEqual(ok.types, ["概念VIP", "畅听VIP"]);
  assert.deepEqual(ok.byType, [
    { type: "概念VIP", days: 2 },
    { type: "畅听VIP", days: 1 },
  ]);
  assert.equal(ok.text, "本月已领取 3 天（概念VIP、畅听VIP）");
  assert.match(ok.text, /3 天/);
  assert.doesNotMatch(ok.text, /总/);
  assert.equal(ok.error, "");
  assert.ok(ok.updatedAt > 0);
  const legacy = daily.buildMonthSummary({ month: "2026-12", days: 6, text: "本月已领取 6 天", error: "" });
  assert.deepEqual(legacy.types, []);
  assert.deepEqual(legacy.byType, []);
  assert.equal(legacy.text, "本月已领取 6 天");
  assert.equal(legacy.days, 6);
  const bad = daily.buildMonthSummary({ month: "2026-12", items: [], total: 9, text: "本月已领取 9 天", error: "网络异常" });
  assert.equal(bad.days, 0);
  assert.deepEqual(bad.types, []);
  assert.deepEqual(bad.byType, []);
  assert.equal(bad.text, "");
  assert.equal(bad.error, "网络异常");
});

test("daily-vip-signin manifest matches the in-repo enhancement", () => {
  const dailyManifest = JSON.parse(readFileSync(new URL("../daily-vip-signin/manifest.json", import.meta.url), "utf8"));
  assert.equal(dailyManifest.id, "daily-vip-signin");
  assert.equal(dailyManifest.version, "1.3.10");
  assert.equal(dailyManifest.main, "index.js");
  assert.equal(typeof daily.beijingDate, "function");
  assert.equal(typeof daily.formatBeijingTime, "function");
  assert.equal(typeof daily.buildMonthlyRecords, "function");
  assert.equal(typeof daily.describeDailyResult, "function");
  assert.equal(typeof daily.claimUpgradeDelayMs, "function");
  assert.equal(daily.DAILY_DELAY_MIN_MINUTES, 1);
  assert.equal(daily.DAILY_DELAY_MAX_MINUTES, 60);
  assert.equal(typeof daily.validateDailySchedule, "function");
  assert.equal(typeof daily.normalizeDailySchedule, "function");
  assert.equal(typeof daily.formatDailyScheduleRange, "function");
  assert.equal(typeof daily.pickDailyScheduledTriggerAt, "function");
  assert.equal(typeof daily.retryIntervalMs, "function");
});

test("daily-vip-signin formatBeijingTime renders HH:mm in Beijing time", () => {
  assert.equal(daily.formatBeijingTime(Date.UTC(2026, 11, 29, 8, 17)), "16:17");
  assert.equal(daily.formatBeijingTime(Date.UTC(2026, 11, 29, 16, 0)), "00:00");
  assert.equal(daily.formatBeijingTime(Date.UTC(2026, 0, 1, 0, 5)), "08:05");
  assert.equal(daily.formatBeijingTime(0), "");
  assert.equal(daily.formatBeijingTime(undefined), "");
});

test("daily-vip-signin merges two backend steps into one result and randomly waits 3-5 seconds between them", () => {
  assert.equal(daily.CLAIM_UPGRADE_GAP_MIN_MS, 3000);
  assert.equal(daily.CLAIM_UPGRADE_GAP_MAX_MS, 5000);
  assert.equal(daily.claimUpgradeDelayMs(() => 0), 3000);
  assert.equal(daily.claimUpgradeDelayMs(() => 1), 5000);
  assert.equal(daily.claimUpgradeDelayMs(() => 0.25), 3500);
  assert.equal(daily.claimUpgradeDelayMs(() => 0.5), 4000);
  assert.equal(daily.claimUpgradeDelayMs(() => 0.999999999), 5000);
  const sampled = [0, 0.1, 0.25, 0.5, 0.75, 0.9, 0.999999].map((v) => daily.claimUpgradeDelayMs(() => v));
  assert.ok(new Set(sampled).size > 1);
  assert.ok(sampled.every((ms) => Number.isInteger(ms) && ms >= 3000 && ms <= 5000));
  assert.match(readFileSync(new URL("../daily-vip-signin/index.js", import.meta.url), "utf8"), /await sleep\(claimUpgradeDelayMs\(\)\)/);
});

test("daily-vip-signin validates cross-midnight schedule settings and formats the effective window", () => {
  assert.deepEqual(daily.DAILY_SCHEDULE_DEFAULT, { time: "00:00", delayMin: 1, delayMax: 30 });
  assert.equal(daily.formatDailyScheduleRange(daily.DAILY_SCHEDULE_DEFAULT), "00:01～00:30");
  assert.equal(daily.formatDailyScheduleRange({ time: "23:00", delayMin: 30, delayMax: 59 }), "23:30～23:59");
  assert.equal(daily.formatDailyScheduleRange({ time: "12:00", delayMin: 5, delayMax: 6 }), "12:05～12:06");
  assert.equal(daily.formatDailyScheduleRange({ time: "12:00", delayMin: 0, delayMax: 0 }), "");
  assert.equal(daily.formatDailyScheduleRange({ time: "24:00", delayMin: 0, delayMax: 1 }), "");
  assert.deepEqual(daily.validateDailySchedule({ time: "01:30", delayMin: "5", delayMax: 20 }), {
    ok: true,
    schedule: { time: "01:30", delayMin: 5, delayMax: 20 },
  });
  assert.equal(daily.validateDailySchedule(null).ok, false);
  assert.equal(daily.validateDailySchedule({ time: "24:00", delayMin: 0, delayMax: 1 }).error, "请选择有效的签到时间");
  assert.equal(daily.validateDailySchedule({ time: "12:60", delayMin: 0, delayMax: 1 }).ok, false);
  assert.equal(daily.validateDailySchedule({ time: "00:00", delayMin: -1, delayMax: 5 }).error, "随机延迟请输入 1～60 的整数分钟");
  assert.equal(daily.validateDailySchedule({ time: "00:00", delayMin: 0, delayMax: 5 }).error, "随机延迟请输入 1～60 的整数分钟");
  assert.equal(daily.validateDailySchedule({ time: "00:00", delayMin: 1, delayMax: 61 }).error, "随机延迟请输入 1～60 的整数分钟");
  assert.equal(daily.validateDailySchedule({ time: "00:00", delayMin: 1.5, delayMax: 5 }).ok, false);
  assert.equal(daily.validateDailySchedule({ time: "00:00", delayMin: 10, delayMax: 5 }).error, "最小延迟必须小于最大延迟");
  assert.equal(daily.validateDailySchedule({ time: "00:00", delayMin: 10, delayMax: 10 }).error, "最小延迟必须小于最大延迟");
  assert.equal(daily.validateDailySchedule({ time: "23:29", delayMin: 1, delayMax: 30 }).ok, true);
  assert.equal(daily.validateDailySchedule({ time: "23:30", delayMin: 1, delayMax: 29 }).ok, true);
  assert.equal(daily.validateDailySchedule({ time: "23:30", delayMin: 1, delayMax: 30 }).error, "最晚触发时间不能超过当天 23:59");
  assert.deepEqual(daily.normalizeDailySchedule({ time: "bad" }), daily.DAILY_SCHEDULE_DEFAULT);
  assert.deepEqual(daily.normalizeDailySchedule({ time: "03:00", delayMin: 1, delayMax: 60 }), { time: "03:00", delayMin: 1, delayMax: 60 });
  assert.deepEqual(daily.normalizeDailySchedule({ time: "03:00", delayMin: 0, delayMax: 60 }), daily.DAILY_SCHEDULE_DEFAULT);
});

test("daily-vip-signin picks the cross-midnight trigger inside [time + min delay, time + max delay]", () => {
  const dayStart = Date.parse("2026-12-29T00:00:00+08:00");
  assert.equal(daily.beijingDate(dayStart + 60 * 60 * 1000), "2026-12-29", "传入毫秒时间戳时应按该时刻取北京时间日期");
  const schedule = { time: "01:30", delayMin: 10, delayMax: 20 };
  const earliest = dayStart + (90 + 10) * 60 * 1000;
  const latest = dayStart + (90 + 20) * 60 * 1000;
  assert.equal(daily.pickDailyScheduledTriggerAt(dayStart + 60 * 60 * 1000, schedule, () => 0), earliest);
  assert.equal(daily.pickDailyScheduledTriggerAt(dayStart + 60 * 60 * 1000, schedule, () => 1), latest);
  assert.equal(daily.pickDailyScheduledTriggerAt(dayStart + 60 * 60 * 1000, schedule, () => 0.5), earliest + 5 * 60 * 1000);
  for (const random of [0, 0.1, 0.33, 0.5, 0.75, 0.9, 1]) {
    const at = daily.pickDailyScheduledTriggerAt(dayStart + 60 * 60 * 1000, schedule, () => random);
    assert.ok(at >= earliest && at <= latest && Number.isInteger(at));
  }
  const mid = dayStart + 105 * 60 * 1000;
  assert.equal(daily.pickDailyScheduledTriggerAt(mid, schedule, () => 0), mid);
  assert.equal(daily.pickDailyScheduledTriggerAt(mid, schedule, () => 1), latest);
  const late = dayStart + 121 * 60 * 1000;
  assert.equal(daily.pickDailyScheduledTriggerAt(late, schedule, () => 0), late);
  assert.equal(daily.pickDailyScheduledTriggerAt(dayStart + 10 * 1000, daily.DAILY_SCHEDULE_DEFAULT, () => 0), dayStart + 60 * 1000);
  assert.equal(daily.pickDailyScheduledTriggerAt(dayStart + 10 * 1000, daily.DAILY_SCHEDULE_DEFAULT, () => 1), dayStart + 30 * 60 * 1000);
});

test("daily-vip-signin describeDailyResult stays available after daily run", () => {
  assert.equal(daily.describeDailyResult(null), "未执行");
  assert.equal(daily.describeDailyResult({ done: false, claim: null, upgrade: null }), "未执行");
  assert.equal(daily.describeDailyResult({
    done: false,
    claim: { state: "ok" },
    upgrade: { state: "ok" },
  }), "已完成（概念VIP）");
  assert.equal(daily.describeDailyResult({ done: true, claim: null, upgrade: null }), "已完成（概念VIP）");
  assert.equal(daily.describeDailyResult({
    done: false,
    claim: { state: "ok" },
    upgrade: { state: "fail", msg: "网络异常" },
  }), "升级奖励失败：网络异常");
  assert.equal(daily.describeDailyResult({
    done: false,
    claim: { state: "fail", msg: "登录已失效" },
    upgrade: { state: "skip" },
  }), "失败：登录已失效");
  assert.equal(daily.describeDailyResult({
    done: false,
    claim: { state: "already" },
    upgrade: null,
  }), "已签到，升级奖励未执行");
});

test("daily-vip-signin buildMonthlyRecords uses full server month list and only supplements local times", () => {
  const rows = daily.buildMonthlyRecords([
    { day: "2026-12-17", vipType: "畅听VIP" },
    { day: "2026-12-26", vipType: "概念VIP" },
    { day: "2026-12-29", vipType: "概念VIP" },
    { day: "2026-12-18", vipType: "畅听VIP" },
    { day: "2026-12-28", vipType: "概念VIP" },
    { day: "2026-12-27", vipType: "概念VIP" },
  ], [
    { date: "2026-12-29", claim: "ok", upgrade: "ok", at: Date.UTC(2026, 11, 28, 16, 0) },
    { date: "2026-12-28", claim: "ok", upgrade: "ok", at: Date.UTC(2026, 11, 28, 0, 1) },
    { date: "2026-12-27", claim: "already", upgrade: "ok", at: Date.UTC(2026, 11, 26, 16, 53) },
  ]);
  assert.deepEqual(rows.map((row) => row.date), [
    "2026-12-29", "2026-12-28", "2026-12-27", "2026-12-26", "2026-12-18", "2026-12-17",
  ]);
  assert.deepEqual(rows.map((row) => row.time), ["00:00", "08:01", "00:53", "", "", ""]);
  assert.equal(rows.filter((row) => row.vipType === "概念VIP").length, 4);
  assert.equal(rows.filter((row) => row.vipType === "畅听VIP").length, 2);
  assert.deepEqual(daily.buildMonthlyRecords(null, null), []);
});

function flattenText(node) {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(flattenText).join(" ");
  if (typeof node === "object") {
    if (node.tag && typeof node.tag === "object" && typeof node.tag.setup === "function") {
      const render = node.tag.setup();
      if (typeof render === "function") return flattenText(render());
    }
    if (typeof node.setup === "function" && node.children === undefined) {
      const render = node.setup();
      if (typeof render === "function") return flattenText(render());
    }
    if (node.children !== undefined) return flattenText(node.children);
  }
  return "";
}

function findVNode(node, className) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findVNode(child, className);
      if (hit) return hit;
    }
    return null;
  }
  if (node.tag && typeof node.tag === "object" && typeof node.tag.setup === "function") {
    const render = node.tag.setup();
    return typeof render === "function" ? findVNode(render(), className) : null;
  }
  if (typeof node.setup === "function" && node.children === undefined) {
    const render = node.setup();
    return typeof render === "function" ? findVNode(render(), className) : null;
  }
  if (node.props && node.props.class === className) return node;
  return node.children !== undefined ? findVNode(node.children, className) : null;
}

function findVNodeByAria(node, label) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findVNodeByAria(child, label);
      if (hit) return hit;
    }
    return null;
  }
  if (node.tag && typeof node.tag === "object" && typeof node.tag.setup === "function") {
    const render = node.tag.setup();
    return typeof render === "function" ? findVNodeByAria(render(), label) : null;
  }
  if (typeof node.setup === "function" && node.children === undefined) {
    const render = node.setup();
    return typeof render === "function" ? findVNodeByAria(render(), label) : null;
  }
  if (node.props && node.props["aria-label"] === label) return node;
  return node.children !== undefined ? findVNodeByAria(node.children, label) : null;
}

function findPickerOption(node, value) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findPickerOption(child, value);
      if (hit) return hit;
    }
    return null;
  }
  if (node.tag && typeof node.tag === "object" && typeof node.tag.setup === "function") {
    const render = node.tag.setup();
    return typeof render === "function" ? findPickerOption(render(), value) : null;
  }
  if (typeof node.setup === "function" && node.children === undefined) {
    const render = node.setup();
    return typeof render === "function" ? findPickerOption(render(), value) : null;
  }
  if (
    node.props
    && node.props.class === "dvs-picker-option"
    && node.props["data-value"] === String(value)
  ) return node;
  return node.children !== undefined ? findPickerOption(node.children, value) : null;
}

function createDailyHost(withUi, options = {}) {
  const storage = new Map(Object.entries(options.storage || {}));
  const calls = { claim: 0, upgrade: 0, month: 0 };
  const disposers = [];
  const cleanups = { titlebar: 0, teleport: 0, css: 0 };
  const registered = [];
  let teleported = null;
  let cssText = "";
  const vue = {
    reactive: (obj) => obj,
    ref: (value) => ({ value }),
    h: (tag, props, children) => ({ tag, props, children }),
    defineComponent: (options) => options,
    defineAsyncComponent: (component) => component,
    watch: () => () => {},
  };
  const ctx = {
    vue,
    pinia: { state: { value: { user: { info: options.loggedIn ? { token: "test-token", userid: 1 } : null } } } },
    storage: {
      get: async (key) => storage.get(key),
      set: async (key, value) => { storage.set(key, value); },
    },
    kugou: {
      user: {
        claimDayVip: async () => {
          calls.claim += 1;
          return options.claimResult || { status: 0, error_msg: "测试失败" };
        },
        upgradeDayVip: async () => {
          calls.upgrade += 1;
          return { status: 0, error_msg: "测试失败" };
        },
        getVipMonthRecord: async () => {
          calls.month += 1;
          return options.monthResult || { data: { month: daily.beijingDate().slice(0, 7), list: [] } };
        },
      },
    },
    dispose: (fn) => { disposers.push(fn); },
  };
  if (withUi) {
    ctx.ui = {
      components: { Switch: { name: "SwitchMock" } },
      teleport: (component, options) => {
        teleported = { component, options };
        return () => { cleanups.teleport += 1; };
      },
      titlebar: {
        register: (meta) => {
          registered.push(meta);
          return () => { cleanups.titlebar += 1; };
        },
      },
    };
    ctx.css = {
      inject: (css) => {
        cssText = css;
        return () => { cleanups.css += 1; };
      },
    };
  }
  return {
    ctx,
    storage,
    calls,
    registered,
    cleanups,
    getTeleported: () => teleported,
    getCssText: () => cssText,
    disposeAll: () => { for (const fn of disposers) fn(); },
  };
}

test("daily-vip-signin registers a pinned toolbar entry that opens and closes the read-only status panel", async () => {
  const host = createDailyHost(true);
  daily.activate(host.ctx);
  try {
    assert.equal(host.registered.length, 1);
    const meta = host.registered[0];
    assert.equal(meta.id, "daily-vip-signin");
    assert.equal(meta.title, "自动签到");
    assert.equal(meta.icon, "tabler:calendar-check");
    assert.equal(meta.defaultPlacement, "toolbar");
    assert.equal(typeof meta.onClick, "function");
    assert.match(host.getTeleported().options.id, /daily-vip-signin/);
    assert.match(host.getCssText(), /\.dvs-dialog-mask/);

    const dialog = host.getTeleported().component;
    assert.equal(dialog.setup()(), null, "入口未点击时弹窗不渲染");
    meta.onClick();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const tree = dialog.setup()();
    const text = flattenText(tree);
    for (const expected of ["自动签到领VIP", "签到状态", "未登录", "本月记录", "暂无记录"]) {
      assert.ok(text.includes(expected), "面板应显示 " + expected);
    }
    assert.ok(!text.includes("每日签到"), "每日签到结果应整合进签到状态，不再单独占一行");
    assert.ok(!text.includes("本月领取"), "本月领取应放到本月记录标题右侧，不再单独占一行");
    assert.ok(!text.includes("升级奖励"), "签到与升级奖励应合并为一行，不再单独显示升级奖励行");
    assert.ok(!text.includes("今日状态"));
    assert.ok(!text.includes("最近记录"));
    assert.match(host.getCssText(), /\.dvs-switch-row/);
    assert.match(host.getCssText(), /\.dvs-vip-chip/);
    assert.match(host.getCssText(), /\.dvs-dialog\s*\{[^}]*width:\s*400px/);
    assert.match(host.getCssText(), /\.dvs-dialog\s*\{[^}]*height:\s*min\(600px/);
    assert.match(host.getCssText(), /\.dvs-schedule-fields/);
    assert.match(host.getCssText(), /\.dvs-picker-trigger/);
    assert.match(host.getCssText(), /\.dvs-picker-popover/);
    assert.match(host.getCssText(), /\.dvs-picker-option/);
    assert.match(host.getCssText(), /\.dvs-dialog\s*\{[^}]*overflow:\s*hidden/);
    assert.match(host.getCssText(), /\.dvs-body\s*\{[^}]*min-height:\s*0/);
    assert.match(host.getCssText(), /\.dvs-body > \.dvs-history-card\s*\{[^}]*overflow-y:\s*auto/);
    const autoSwitch = findVNodeByAria(tree, "自动签到开关");
    assert.ok(autoSwitch, "面板应渲染自动签到开关");
    assert.equal(autoSwitch.props.modelValue, true);
    assert.equal(typeof autoSwitch.props["onUpdate:modelValue"], "function");
    const refresh = findVNode(tree, "dvs-refresh-btn");
    assert.ok(refresh);
    assert.equal(refresh.props["aria-label"], "刷新签到状态");
    const close = findVNode(tree, "dvs-dialog-close");
    assert.ok(close);
    close.props.onClick();
    assert.equal(dialog.setup()(), null, "关闭按钮应隐藏弹窗");

    host.disposeAll();
    assert.deepEqual(host.cleanups, { titlebar: 1, teleport: 1, css: 1 });
  } finally {
    host.disposeAll();
  }
});

test("daily-vip-signin status panel splits monthly VIP days and only lists current-month records", async () => {
  const month = daily.beijingDate().slice(0, 7);
  const [year, monthNumber] = month.split("-").map(Number);
  const previousMonth = monthNumber === 1
    ? `${year - 1}-12-15`
    : `${year}-${String(monthNumber - 1).padStart(2, "0")}-15`;
  const recordAt = Date.UTC(year, monthNumber - 1, 1, 8, 17);
  const host = createDailyHost(true, {
    loggedIn: true,
    monthResult: {
      data: {
        month,
        list: [
          { day: `${month}-02`, vip_type: "tvip" },
          { day: `${month}-01`, vip_type: "svip" },
          { day: `${month}-03`, vip_type: "svip" },
        ],
      },
    },
    storage: {
      record: {
        date: daily.beijingDate(),
        done: true,
        claim: { state: "ok" },
        upgrade: { state: "ok" },
        at: recordAt,
      },
      history: [
        { date: `${month}-01`, claim: "ok", upgrade: "ok", at: recordAt },
        { date: previousMonth, claim: "ok", upgrade: "ok", at: 2 },
      ],
      monthSummary: {
        month,
        days: 3,
        types: ["畅听VIP", "概念VIP"],
        byType: [{ type: "畅听VIP", days: 1 }, { type: "概念VIP", days: 2 }],
        text: "本月已领取 3 天（畅听VIP、概念VIP）",
        error: "",
      },
    },
  });
  daily.activate(host.ctx);
  try {
    await new Promise((resolve) => setTimeout(resolve, 10));
    host.registered[0].onClick();
    await new Promise((resolve) => setTimeout(resolve, 25));
    const tree = host.getTeleported().component.setup()();
    const text = flattenText(tree);
    const heroValue = findVNode(tree, "dvs-hero-value");
    assert.equal(flattenText(heroValue), "已完成（概念VIP）", "每日签到结果应整合进签到状态");
    assert.ok(!text.includes("每日签到"), "签到结果已整合进状态，不再单独占一行");
    assert.ok(!text.includes("本月领取"), "本月领取标签应移到本月记录标题右侧");
    assert.ok(text.includes("1天畅听VIP"), "应分开显示畅听VIP天数");
    assert.ok(text.includes("2天概念VIP"), "应分开显示概念VIP天数");
    assert.ok(!text.includes("本月已领取"), "面板不应使用旧摘要文案");
    assert.ok(text.includes("本月记录"));
    assert.ok(!text.includes("最近记录"));
    assert.ok(text.includes(`${month}-01 16:17`), "本机执行过的日期应补充北京时间 HH:mm");
    assert.ok(text.includes(`${month}-02`), "服务器返回的完整记录不应因本机没有执行历史而缺失");
    assert.ok(text.includes(`${month}-03`), "服务器返回的完整记录应全部展示");
    assert.ok(!text.includes("签到 已领取"), "记录行不再显示本机步骤状态");
    assert.ok(!text.includes("升级 已领取"), "记录行不再显示本机步骤状态");
    assert.ok(!text.includes("本月记录取自酷狗月度领取记录"), "面板不再显示脚注");
    assert.ok(!text.includes(previousMonth), "不应显示上月记录");
    assert.ok(!text.includes("日期 "), "面板顶部不显示日期");
    assert.ok(!text.includes("今日"), "状态文案不再使用今日");
    const monthRow = findVNode(tree, "dvs-vip-list");
    assert.ok(monthRow, "月度领取应按类型渲染为独立标签");
    assert.equal(flattenText(monthRow).split("VIP").length - 1, 2, "两种 VIP 类型分开显示");
    const sectionHead = findVNode(tree, "dvs-section-head");
    assert.ok(sectionHead, "本月记录标题与月度领取标签应在同一行");
    const sectionText = flattenText(sectionHead);
    assert.ok(sectionText.startsWith("本月记录"), "本月记录标题应在左侧");
    assert.ok(sectionText.includes("1天畅听VIP") && sectionText.includes("2天概念VIP"), "月度领取标签应在标题右侧");
  } finally {
    host.disposeAll();
  }
});

test("daily-vip-signin uses host-style wheel pickers with strict 1-60 min range and persists settings", async () => {
  const host = createDailyHost(true, {
    loggedIn: true,
    storage: {
      settings: {
        autoSignEnabled: true,
        legacyField: "keep",
        schedule: { time: "03:15", delayMin: 2, delayMax: 9 },
      },
    },
  });
  daily.activate(host.ctx);
  try {
    await new Promise((resolve) => setTimeout(resolve, 10));
    host.registered[0].onClick();
    await new Promise((resolve) => setTimeout(resolve, 25));
    let tree = host.getTeleported().component.setup()();
    let text = flattenText(tree);
    assert.ok(text.includes("跨天挂机签到时间"));
    assert.ok(text.includes("仅长期不关机跨零点时兜底；自启/重启后的首次签到仍立即执行"));
    assert.ok(text.includes("实际触发区间：每天 03:17～03:24"));
    const timeTrigger = findVNodeByAria(tree, "跨天挂机签到时间");
    const minTrigger = findVNodeByAria(tree, "随机最小延迟分钟");
    const maxTrigger = findVNodeByAria(tree, "随机最大延迟分钟");
    assert.ok(flattenText(timeTrigger).includes("03:15"));
    assert.ok(flattenText(minTrigger).includes("2 分钟"));
    assert.ok(flattenText(maxTrigger).includes("9 分钟"));
    assert.equal(timeTrigger.props["aria-haspopup"], "dialog");
    assert.equal(timeTrigger.props["aria-expanded"], false);

    timeTrigger.props.onClick({ currentTarget: null });
    tree = host.getTeleported().component.setup()();
    text = flattenText(tree);
    assert.ok(text.includes("此刻"));
    assert.ok(text.includes("确定"));
    assert.ok(findVNode(tree, "dvs-picker-popover"), "时间选择应使用统一弹层");
    assert.equal(findVNodeByAria(tree, "跨天挂机签到时间").props["aria-expanded"], true);
    const hour04 = findPickerOption(tree, "04");
    assert.ok(hour04, "小时滚轮应包含相邻候选");
    hour04.props.onClick();
    tree = host.getTeleported().component.setup()();
    const minuteList = findVNodeByAria(tree, "签到时间分钟");
    for (let i = 0; i < 15; i += 1) {
      minuteList.props.onKeydown({ key: "ArrowDown", preventDefault() {} });
    }
    findVNode(tree, "dvs-picker-confirm").props.onClick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    tree = host.getTeleported().component.setup()();
    assert.equal(findVNode(tree, "dvs-picker-popover"), null, "确定后应收起选择弹层");
    assert.ok(flattenText(tree).includes("实际触发区间：每天 04:32～04:39"));
    assert.ok(flattenText(findVNodeByAria(tree, "跨天挂机签到时间")).includes("04:30"));
    assert.deepEqual(host.storage.get("settings").schedule, { time: "04:30", delayMin: 2, delayMax: 9 }, "确认签到时间后应立即保存该项");

    findVNodeByAria(tree, "随机最小延迟分钟").props.onClick({ currentTarget: null });
    tree = host.getTeleported().component.setup()();
    findVNodeByAria(tree, "最小延迟候选值").props.onWheel({
      deltaY: 100,
      deltaMode: 0,
      preventDefault() {},
    });
    tree = host.getTeleported().component.setup()();
    assert.equal(findPickerOption(tree, "3").props["aria-selected"], "true", "滚轮应切换到下一档");
    findVNodeByAria(tree, "最小延迟候选值").props.onKeydown({ key: "End", preventDefault() {} });
    findVNode(tree, "dvs-picker-confirm").props.onClick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    tree = host.getTeleported().component.setup()();
    assert.ok(flattenText(tree).includes("实际触发区间：每天 04:38～04:39"), "最小延迟上限应为最大延迟-1");
    assert.deepEqual(host.storage.get("settings").schedule, { time: "04:30", delayMin: 8, delayMax: 9 }, "确认最小延迟后应立即保存该项");

    findVNodeByAria(tree, "随机最大延迟分钟").props.onClick({ currentTarget: null });
    tree = host.getTeleported().component.setup()();
    findVNodeByAria(tree, "最大延迟候选值").props.onKeydown({ key: "End", preventDefault() {} });
    findVNode(tree, "dvs-picker-confirm").props.onClick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    tree = host.getTeleported().component.setup()();
    assert.ok(flattenText(tree).includes("实际触发区间：每天 04:38～05:30"), "最大延迟上限应为 60 分钟");
    assert.deepEqual(host.storage.get("settings").schedule, { time: "04:30", delayMin: 8, delayMax: 60 }, "确认最大延迟后应立即保存该项");

    findVNodeByAria(tree, "随机最小延迟分钟").props.onClick({ currentTarget: null });
    tree = host.getTeleported().component.setup()();
    findVNodeByAria(tree, "最小延迟候选值").props.onKeydown({ key: "End", preventDefault() {} });
    findVNode(tree, "dvs-picker-confirm").props.onClick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    tree = host.getTeleported().component.setup()();
    assert.ok(flattenText(tree).includes("实际触发区间：每天 05:29～05:30"), "最小延迟不可等于最大延迟 60");
    assert.deepEqual(host.storage.get("settings").schedule, { time: "04:30", delayMin: 59, delayMax: 60 });

    findVNodeByAria(tree, "随机最小延迟分钟").props.onClick({ currentTarget: null });
    tree = host.getTeleported().component.setup()();
    findVNodeByAria(tree, "最小延迟候选值").props.onKeydown({ key: "Home", preventDefault() {} });
    findVNode(tree, "dvs-picker-confirm").props.onClick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    tree = host.getTeleported().component.setup()();
    findVNodeByAria(tree, "随机最大延迟分钟").props.onClick({ currentTarget: null });
    tree = host.getTeleported().component.setup()();
    findVNodeByAria(tree, "最大延迟候选值").props.onKeydown({ key: "Home", preventDefault() {} });
    findVNode(tree, "dvs-picker-confirm").props.onClick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    tree = host.getTeleported().component.setup()();
    assert.ok(flattenText(tree).includes("实际触发区间：每天 04:31～04:32"), "最大延迟下限应为最小延迟+1");
    assert.deepEqual(host.storage.get("settings").schedule, { time: "04:30", delayMin: 1, delayMax: 2 });

    findVNodeByAria(tree, "随机最大延迟分钟").props.onClick({ currentTarget: null });
    tree = host.getTeleported().component.setup()();
    findVNodeByAria(tree, "最大延迟候选值").props.onKeydown({ key: "End", preventDefault() {} });
    findVNode(tree, "dvs-picker-confirm").props.onClick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    tree = host.getTeleported().component.setup()();
    assert.ok(flattenText(tree).includes("实际触发区间：每天 04:31～05:30"));
    assert.equal(findVNode(tree, "dvs-save-btn"), null, "时间选择确认即保存，不再显示单独保存按钮");
    const saved = host.storage.get("settings");
    assert.deepEqual(saved.schedule, { time: "04:30", delayMin: 1, delayMax: 60 });
    assert.equal(saved.autoSignEnabled, true, "保存挂机设置不应覆盖自动签到开关");
    assert.equal(saved.legacyField, "keep", "保存挂机设置应保留其他历史字段");
    tree = host.getTeleported().component.setup()();
    text = flattenText(tree);
    assert.ok(text.includes("已保存"));
    assert.ok(text.includes("实际触发区间：每天 04:31～05:30"));
    assert.ok(flattenText(findVNodeByAria(tree, "跨天挂机签到时间")).includes("04:30"));
    assert.ok(flattenText(findVNodeByAria(tree, "随机最小延迟分钟")).includes("1 分钟"));
    assert.ok(flattenText(findVNodeByAria(tree, "随机最大延迟分钟")).includes("60 分钟"));
    assert.equal(host.calls.claim, 0, "仅打开面板与保存设置不应发起签到请求");
  } finally {
    host.disposeAll();
  }
});

test("daily-vip-signin quick-now only moves the wheel draft and waits for confirm", async () => {
  const host = createDailyHost(true, {
    loggedIn: true,
    storage: {
      settings: {
        autoSignEnabled: true,
        schedule: { time: "03:15", delayMin: 2, delayMax: 9 },
      },
    },
  });
  daily.activate(host.ctx);
  try {
    await new Promise((resolve) => setTimeout(resolve, 10));
    host.registered[0].onClick();
    await new Promise((resolve) => setTimeout(resolve, 25));
    let tree = host.getTeleported().component.setup()();
    findVNodeByAria(tree, "跨天挂机签到时间").props.onClick({ currentTarget: null });
    tree = host.getTeleported().component.setup()();
    const originalNow = Date.now;
    Date.now = () => Date.parse("2026-12-30T04:34:00Z");
    try {
      findVNode(tree, "dvs-picker-quick").props.onClick();
    } finally {
      Date.now = originalNow;
    }
    tree = host.getTeleported().component.setup()();
    assert.ok(findVNode(tree, "dvs-picker-popover"), "点「此刻」后弹层应保持打开，等待用户确认");
    assert.equal(findPickerOption(tree, "12").props["aria-selected"], "true", "「此刻」应把小时滚轮定位到当前北京时间");
    assert.equal(findPickerOption(tree, "34").props["aria-selected"], "true", "「此刻」应把分钟滚轮定位到当前北京时间");
    assert.ok(flattenText(findVNodeByAria(tree, "跨天挂机签到时间")).includes("03:15"), "点「此刻」不应直接应用时间");
    assert.deepEqual(host.storage.get("settings").schedule, { time: "03:15", delayMin: 2, delayMax: 9 }, "点「此刻」不应直接保存设置");
    assert.equal(host.calls.claim, 0, "点「此刻」不应发起签到请求");

    findVNode(tree, "dvs-picker-confirm").props.onClick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    tree = host.getTeleported().component.setup()();
    assert.equal(findVNode(tree, "dvs-picker-popover"), null, "只有点「确定」后弹层才收起");
    assert.deepEqual(host.storage.get("settings").schedule, { time: "12:34", delayMin: 2, delayMax: 9 }, "点「确定」后才应用并保存当前时间");
    assert.ok(flattenText(tree).includes("实际触发区间：每天 12:36～12:43"));
  } finally {
    host.disposeAll();
  }
});

test("daily-vip-signin auto toggle persists autoSignEnabled and restarts today's run when turned on", async () => {
  const host = createDailyHost(true, {
    loggedIn: true,
    storage: { settings: { autoSignEnabled: true, legacyField: "keep" } },
  });
  daily.activate(host.ctx);
  try {
    await new Promise((resolve) => setTimeout(resolve, 10));
    host.registered[0].onClick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    let tree = host.getTeleported().component.setup()();
    let autoSwitch = findVNodeByAria(tree, "自动签到开关");
    assert.equal(autoSwitch.props.modelValue, true);
    assert.equal(host.calls.claim, 0, "仅打开面板不会发起签到请求");

    await autoSwitch.props["onUpdate:modelValue"](false);
    assert.equal(host.storage.get("settings").autoSignEnabled, false);
    assert.equal(host.storage.get("settings").legacyField, "keep", "保存开关时保留历史字段");
    assert.equal(host.calls.claim, 0);
    tree = host.getTeleported().component.setup()();
    let text = flattenText(tree);
    assert.ok(text.includes("已关闭，仅查看状态"));
    autoSwitch = findVNodeByAria(tree, "自动签到开关");
    assert.equal(autoSwitch.props.modelValue, false);

    await autoSwitch.props["onUpdate:modelValue"](true);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(host.storage.get("settings").autoSignEnabled, true);
    assert.equal(host.calls.claim, 1, "重新开启后应立即尝试当天签到");
    assert.equal(host.calls.upgrade, 0, "每日签到失败后不应继续升级奖励");
    tree = host.getTeleported().component.setup()();
    assert.equal(findVNodeByAria(tree, "自动签到开关").props.modelValue, true);
  } finally {
    host.disposeAll();
  }
});

test("daily-vip-signin auto toggle defaults on and honors autoSignEnabled=false from storage", async () => {
  const offHost = createDailyHost(true, {
    loggedIn: true,
    storage: { settings: { autoSignEnabled: false } },
  });
  daily.activate(offHost.ctx);
  try {
    await new Promise((resolve) => setTimeout(resolve, 10));
    offHost.registered[0].onClick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const tree = offHost.getTeleported().component.setup()();
    const autoSwitch = findVNodeByAria(tree, "自动签到开关");
    assert.equal(autoSwitch.props.modelValue, false);
    const text = flattenText(tree);
    assert.ok(text.includes("已关闭"));
    assert.equal(offHost.calls.claim, 0, "已关闭时不得自动发起签到");
  } finally {
    offHost.disposeAll();
  }

  const legacyHost = createDailyHost(true, {
    loggedIn: true,
    storage: { settings: { autoEnabled: false } },
  });
  daily.activate(legacyHost.ctx);
  try {
    await new Promise((resolve) => setTimeout(resolve, 10));
    legacyHost.registered[0].onClick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const tree = legacyHost.getTeleported().component.setup()();
    assert.equal(findVNodeByAria(tree, "自动签到开关").props.modelValue, true, "旧字段 autoEnabled 不应关闭新开关");
  } finally {
    legacyHost.disposeAll();
  }
});

test("daily-vip-signin still activates without host titlebar UI", async () => {
  const host = createDailyHost(false);
  try {
    assert.doesNotThrow(() => daily.activate(host.ctx));
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(host.getTeleported(), null);
  } finally {
    host.disposeAll();
  }
});
