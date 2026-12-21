import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(
  new URL("../water-lyrics/index.js", import.meta.url),
  "utf8",
);
const manifest = JSON.parse(
  await readFile(new URL("../water-lyrics/manifest.json", import.meta.url), "utf8"),
);
const api = await import(
  "data:text/javascript;base64," + Buffer.from(source).toString("base64")
);

class FakeCustomEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.detail = init.detail;
  }
}

const createHarness = ({ wallpaper, clearBackground = false }) => {
  const listeners = new Map();
  const seenLyricsEvents = [];
  const frames = new Map();
  let frameId = 0;

  const makeCanvas = () => ({
    width: 0,
    height: 0,
    style: {},
    getBoundingClientRect: () => ({ width: 640, height: 360 }),
    getContext: () => ({
      setTransform() {},
      clearRect() {},
      createLinearGradient: () => ({ addColorStop() {} }),
      fillRect() {},
      createRadialGradient: () => ({ addColorStop() {} }),
      beginPath() {},
      arc() {},
      fill() {},
    }),
  });
  const canvas = makeCanvas();

  const window = {
    devicePixelRatio: 1,
    addEventListener(type, handler) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(handler);
    },
    removeEventListener(type, handler) {
      listeners.get(type)?.delete(handler);
    },
    dispatchEvent(event) {
      if (event.type === "echomusic:wallpaper-lyrics") {
        seenLyricsEvents.push(event.detail);
      }
      for (const handler of [...(listeners.get(event.type) ?? [])]) handler(event);
      return true;
    },
    requestAnimationFrame(callback) {
      frames.set(++frameId, callback);
      return frameId;
    },
    cancelAnimationFrame(id) {
      frames.delete(id);
    },
  };

  const mounted = [];
  const unmounted = [];
  const watchers = [];
  const registerWatch = (source, callback) => {
    const read = () =>
      typeof source === "function" ? source() : source?.value;
    watchers.push({ source: read, callback, last: read() });
    return () => {};
  };
  const syncWatchers = () => {
    for (const watcher of watchers) {
      const next = watcher.source();
      if (Object.is(next, watcher.last)) continue;
      const previous = watcher.last;
      watcher.last = next;
      watcher.callback(next, previous);
    }
  };

  const vue = {
    defineComponent: (value) => value,
    defineAsyncComponent: (value) => value,
    computed: (getter) => ({
      get value() {
        return getter();
      },
    }),
    ref: (value) => ({ value }),
    watch: registerWatch,
    onMounted: (callback) => mounted.push(callback),
    onUnmounted: (callback) => unmounted.push(callback),
    h(type, props, children) {
      if (type === "canvas") props.ref.value = canvas;
      return { type, props, children };
    },
  };

  const pageState = {
    track: { hash: "hash", name: "测试歌曲" },
    lyrics: {
      lines: [
        { text: "第一行" },
        { text: "第二行" },
        { text: "第三行" },
      ],
      currentIndex: 1,
    },
    view: {
      wallpaper,
      clearBackground,
      frame: { fps: 0, frozen: false },
    },
  };
  const page = {
    state: {
      get value() {
        return pageState;
      },
    },
    panels: { open() {} },
    barrage: { enabled: false, send() {} },
  };
  let registration = null;
  const settings = { value: { particleCount: 2 } };
  const ctx = {
    vue,
    css: { inject: () => () => {} },
    ui: {
      components: {
        LyricPlayerControls: "LyricPlayerControls",
        BarrageControls: "BarrageControls",
      },
      lyricsPage: {
        useSkin: () => ({ settings }),
        register: (entry) => {
          registration = entry;
        },
        openSkins() {},
      },
    },
  };

  const start = async () => {
    globalThis.window = window;
    globalThis.CustomEvent = FakeCustomEvent;
    await api.activate(ctx);
    const component = registration.component;
    const render = component.setup({ page });
    mounted.forEach((callback) => callback());
    return render;
  };
  const stop = () => {
    unmounted.forEach((callback) => callback());
  };

  return {
    pageState,
    listeners,
    seenLyricsEvents,
    frames,
    mount: start,
    unmount: stop,
    syncWatchers,
  };
};

test("water lyric announces takeover in wallpaper and answers host mode queries", async () => {
  const harness = createHarness({ wallpaper: true });
  const render = await harness.mount();

  // 挂载时主动声明一次，覆盖壁纸打开后再切换皮肤、宿主不再重问的情况
  assert.deepEqual(harness.seenLyricsEvents, [{ available: true }]);

  harness.seenLyricsEvents.length = 0;
  globalThis.window.dispatchEvent(
    new FakeCustomEvent("echomusic:wallpaper-mode", { detail: { mode: "follow" } }),
  );
  globalThis.window.dispatchEvent(
    new FakeCustomEvent("echomusic:wallpaper-mode", { detail: { mode: "lyric" } }),
  );
  assert.deepEqual(harness.seenLyricsEvents, [
    { available: true },
    { available: true },
  ]);

  const root = render();
  assert.deepEqual(root.props.class, [
    "water-lyric-skin",
    { "is-clear-wallpaper": false },
  ]);
  assert.equal(
    root.children.some(
      (child) => child.type === "LyricPlayerControls",
    ),
    false,
    "壁纸模式不应挂载播放控制栏",
  );
});

test("main window rendering does not claim wallpaper takeover and keeps controls", async () => {
  const harness = createHarness({ wallpaper: false });
  const render = await harness.mount();
  assert.deepEqual(harness.seenLyricsEvents, []);

  globalThis.window.dispatchEvent(
    new FakeCustomEvent("echomusic:wallpaper-mode", { detail: { mode: "follow" } }),
  );
  assert.deepEqual(harness.seenLyricsEvents, []);

  const root = render();
  assert.equal(
    root.children.some(
      (child) => child.type === "LyricPlayerControls",
    ),
    true,
  );
});

test("clear wallpaper hides the water background and pauses particle animation", async () => {
  const harness = createHarness({ wallpaper: true });
  const render = await harness.mount();
  assert.equal(harness.frames.size, 1);

  harness.pageState.view.clearBackground = true;
  harness.syncWatchers();
  assert.equal(harness.frames.size, 0, "仅歌词模式应停止水波画布动画");
  const clearRoot = render();
  assert.deepEqual(clearRoot.props.class, [
    "water-lyric-skin",
    { "is-clear-wallpaper": true },
  ]);

  harness.pageState.view.clearBackground = false;
  harness.syncWatchers();
  assert.equal(harness.frames.size, 1, "切回跟随播放页后应恢复水波动画");
  assert.deepEqual(render().props.class, [
    "water-lyric-skin",
    { "is-clear-wallpaper": false },
  ]);
  assert.match(source, /\.water-lyric-skin\.is-clear-wallpaper\s*\{[^}]*background:\s*transparent;/s);
  assert.match(source, /\.water-lyric-skin\.is-clear-wallpaper\s+\.water-lyric-bg\s*\{[^}]*visibility:\s*hidden;/s);
});

test("unmount stops listening and returns lyrics to the host so it can fall back", async () => {
  const harness = createHarness({ wallpaper: true });
  await harness.mount();
  harness.seenLyricsEvents.length = 0;
  harness.unmount();
  assert.deepEqual(harness.seenLyricsEvents, [{ available: false }]);
  harness.seenLyricsEvents.length = 0;
  globalThis.window.dispatchEvent(
    new FakeCustomEvent("echomusic:wallpaper-mode", { detail: { mode: "follow" } }),
  );
  assert.deepEqual(harness.seenLyricsEvents, []);
  assert.equal(harness.listeners.get("echomusic:wallpaper-mode")?.size ?? 0, 0);
});

test("non-wallpaper unmount does not emit a wallpaper takeover result", async () => {
  const harness = createHarness({ wallpaper: false });
  await harness.mount();
  harness.seenLyricsEvents.length = 0;
  harness.unmount();
  assert.deepEqual(harness.seenLyricsEvents, []);
});

test("manifest version bumps for the wallpaper fix", () => {
  assert.equal(manifest.id, "water-lyrics");
  assert.equal(manifest.version, "2.0.1");
});
