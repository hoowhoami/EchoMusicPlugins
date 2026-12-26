import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const dir = new URL("../daily-vip-signin/", import.meta.url);
const api = await import(
  "data:text/javascript;base64," +
    Buffer.from(await readFile(new URL("index.js", dir))).toString("base64"),
);
const manifest = JSON.parse(await readFile(new URL("manifest.json", dir), "utf8"));
const index = JSON.parse(await readFile(new URL("../echo-plugins.json", import.meta.url), "utf8"));

test("manifest declares kugou capabilities and the plugin index entry matches", () => {
  assert.equal(manifest.id, "daily-vip-signin");
  assert.equal(manifest.name, "自动签到领VIP");
  assert.match(manifest.description, /^自动领取酷狗概念版「每日签到」/);
  assert.match(manifest.description, /适配 EchoMusic >=2\.3\.4-beta\.4。$/);
  assert.equal(manifest.capabilities.kugouApi, true);
  assert.equal(manifest.capabilities.kugouVerification, true);
  const entry = index.plugins.find((p) => p.id === "daily-vip-signin");
  assert.ok(entry, "missing daily-vip-signin entry in echo-plugins.json");
  assert.equal(entry.path, "daily-vip-signin");
  assert.equal(
    entry.homepage,
    "https://github.com/hoowhoami/EchoMusicPlugins/tree/main/daily-vip-signin",
  );
});

test("failure backoff waits 5 minutes for ordinary failures and 30 minutes for risk/verification", () => {
  const normal = api.retryIntervalMs({ claim: { state: "fail", code: 502, msg: "网络错误" } });
  const risk = api.retryIntervalMs({ claim: { state: "fail", code: 20028, msg: "账号风控" } });
  const verify = api.retryIntervalMs({ upgrade: { state: "fail", code: 0, msg: "安全验证已取消" } });
  assert.equal(normal, 5 * 60 * 1000);
  assert.equal(risk, 30 * 60 * 1000);
  assert.equal(verify, 30 * 60 * 1000);
});

test("settings drops the legacy delaySec field", () => {
  const s = api.normalizeSettings({ autoEnabled: true, delaySec: 60, showSidebar: false });
  assert.equal(s.delaySec, undefined);
  assert.equal(s.autoEnabled, true);
  assert.equal(s.showSidebar, false);
});

test("summarizeMonth keeps only the API month and labels vip types", () => {
  const info = api.summarizeMonth({
    data: {
      month: "2026-12",
      list: [
        { day: "2026-11-30", vip_type: "tvip" },
        { day: "2026-12-17", vip_type: "tvip" },
        { day: "2026-12-26", vip_type: "svip" },
        { day: "2026-12-27", vip_type: "svip" },
        { day: "2026-12-18", vip_type: "tvip" },
      ],
    },
  });
  assert.equal(info.month, "2026-12");
  assert.equal(info.total, 5);
  assert.equal(info.text, "本月已领取 4 天");
  assert.deepEqual(info.items, [
    { day: "2026-12-27", vipType: "概念VIP" },
    { day: "2026-12-26", vipType: "概念VIP" },
    { day: "2026-12-18", vipType: "畅听VIP" },
    { day: "2026-12-17", vipType: "畅听VIP" },
  ]);
});

test("settings has four switches and showSidebar adds/removes the sidebar entry", async () => {
  const store = new Map();
  const sidebar = [];
  const disposers = [];
  let pageDef = null;
  let settingsDef = null;
  const h = (tag, props, children) => ({ tag, props, children });
  const vue = {
    h,
    reactive: (o) => o,
    defineComponent: (c) => c,
    defineAsyncComponent: (c) => ({ __comp: true, inner: c }),
    watch: () => () => {},
    onMounted: () => {},
    onUnmounted: () => {},
  };
  const ctx = {
    id: "daily-vip-signin",
    vue,
    pinia: { state: { value: { user: { info: { token: "test-token", userid: 1 } } } } },
    storage: {
      get: async (k) => (store.has(k) ? structuredClone(store.get(k)) : null),
      set: async (k, v) => store.set(k, structuredClone(v)),
    },
    toast: { success() {}, info() {}, warning() {}, danger() {} },
    kugou: {
      user: {
        claimDayVip: async () => ({ status: 1 }),
        upgradeDayVip: async () => ({ status: 1 }),
        getVipMonthRecord: async () => ({ data: { month: api.beijingDate().slice(0, 7), list: [] } }),
      },
    },
    kugouVerification: { request: async () => ({ ok: false, canceled: true }) },
    ui: {
      addPage: (d) => {
        pageDef = d;
        return () => {};
      },
      settings: {
        define: (d) => {
          settingsDef = d;
        },
      },
      sidebar: {
        addItem: (item) => {
          sidebar.push(item);
          return () => {
            const i = sidebar.indexOf(item);
            if (i >= 0) sidebar.splice(i, 1);
          };
        },
      },
      components: { Switch: { name: "HostSwitch" } },
    },
    dispose: (fn) => disposers.push(fn),
  };

  api.activate(ctx);
  await new Promise((r) => setTimeout(r, 30));
  try {
    assert.equal(pageDef && pageDef.id, "signin");
    assert.equal(pageDef.sidebar, undefined);
    assert.equal(sidebar.length, 1);
    assert.equal(sidebar[0].pageId, "signin");
    assert.equal(sidebar[0].title, "每日签到");

    const renderSettings = settingsDef.component.setup();
    const findSwitches = (node, out) => {
      if (!node) return out;
      if (Array.isArray(node)) {
        for (const n of node) findSwitches(n, out);
        return out;
      }
      if (node.props && typeof node.props.modelValue === "boolean") out.push(node);
      if (node.children) findSwitches(node.children, out);
      return out;
    };
    const switches = findSwitches(renderSettings(), []);
    assert.equal(switches.length, 4);
    assert.equal(switches[3].props.modelValue, true);

    switches[3].props["onUpdate:modelValue"](false);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(sidebar.length, 0);
    assert.equal(store.get("settings").showSidebar, false);
    assert.equal(findSwitches(renderSettings(), [])[3].props.modelValue, false);

    findSwitches(renderSettings(), [])[3].props["onUpdate:modelValue"](true);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(sidebar.length, 1);
    assert.equal(store.get("settings").showSidebar, true);
  } finally {
    for (const d of disposers) d();
  }
  assert.equal(sidebar.length, 0);
});