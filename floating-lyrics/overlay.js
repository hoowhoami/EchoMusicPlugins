/**
 * 竖屏桌面歌词 · 桌面浮窗
 *
 * 与 index.js 内联的常量 / 工具函数保持同步（两份副本，改一处要改两处）。
 * 负责：多行歌词渲染、逐字卡拉OK填色、翻译/音译、悬停控制栏、鼠标穿透。
 */

// ==================== 常量 ====================

const CHANNEL_NAME = "echo-plugin:floating-lyrics:settings";
const STORAGE_KEY = "settings";

const CLOCK_INTERVAL_MS = 33;      // 歌词时钟刷新间隔
const LOOKAHEAD_MS = 120;          // 切换行的提前量
const HEARTBEAT_MS = 2000;         // 心跳间隔

const DEFAULT_SETTINGS = {
  enabled: true,

  lineCount: 6,
  showTranslation: true,
  showRomanization: false,
  filterEnabled: false,
  filterPatterns: "作词|作曲|编曲|制作人|混音|母带|录音|和声|监制|出品|发行|版权|OP|SP|企划|统筹",
  emptyText: "竖屏桌面歌词",

  fontFamily: "",
  fontSize: 28,
  bold: false,
  lineSpacing: 1.9,
  letterSpacing: 2,
  align: "left",
  verticalPosition: "center",
  playedColor: "#55aaff",
  unplayedColor: "#9aa3af",
  opacity: 100,
  textShadow: true,
  showControls: true,
  showVolume: true,

  windowWidth: 420,
  windowHeight: 700,
  lockPosition: false,
  offsetMs: 0,

  shortcutEnabled: true,
  shortcut: "Ctrl+Alt+L",
  unlockShortcutEnabled: true,
  unlockShortcut: "Ctrl+Alt+U",
};

const clamp = (value, min, max) => Math.max(min, Math.min(max, Number(value) || 0));

const normalizeSettings = (value) => {
  const source = value && typeof value === "object" ? value : {};
  return {
    ...DEFAULT_SETTINGS,
    enabled: source.enabled ?? DEFAULT_SETTINGS.enabled,
    lineCount: Math.round(clamp(source.lineCount ?? DEFAULT_SETTINGS.lineCount, 3, 12)),
    showTranslation: source.showTranslation ?? DEFAULT_SETTINGS.showTranslation,
    showRomanization: source.showRomanization ?? DEFAULT_SETTINGS.showRomanization,
    filterEnabled: source.filterEnabled ?? DEFAULT_SETTINGS.filterEnabled,
    filterPatterns:
      typeof source.filterPatterns === "string" ? source.filterPatterns : DEFAULT_SETTINGS.filterPatterns,
    emptyText: typeof source.emptyText === "string" ? source.emptyText : DEFAULT_SETTINGS.emptyText,
    fontFamily: typeof source.fontFamily === "string" ? source.fontFamily : "",
    fontSize: clamp(source.fontSize ?? DEFAULT_SETTINGS.fontSize, 14, 96),
    bold: source.bold ?? DEFAULT_SETTINGS.bold,
    lineSpacing: clamp(source.lineSpacing ?? DEFAULT_SETTINGS.lineSpacing, 1, 3),
    letterSpacing: clamp(source.letterSpacing ?? DEFAULT_SETTINGS.letterSpacing, 0, 12),
    align: ["left", "center", "right"].includes(source.align) ? source.align : "center",
    verticalPosition: ["top", "center", "bottom"].includes(source.verticalPosition)
      ? source.verticalPosition
      : "center",
    playedColor: typeof source.playedColor === "string" ? source.playedColor : DEFAULT_SETTINGS.playedColor,
    unplayedColor:
      typeof source.unplayedColor === "string" ? source.unplayedColor : DEFAULT_SETTINGS.unplayedColor,
    opacity: clamp(source.opacity ?? DEFAULT_SETTINGS.opacity, 10, 100),
    textShadow: source.textShadow ?? DEFAULT_SETTINGS.textShadow,
    showControls: source.showControls ?? DEFAULT_SETTINGS.showControls,
    showVolume: source.showVolume ?? DEFAULT_SETTINGS.showVolume,
    windowWidth: clamp(source.windowWidth ?? DEFAULT_SETTINGS.windowWidth, 320, 3200),
    windowHeight: clamp(source.windowHeight ?? DEFAULT_SETTINGS.windowHeight, 96, 1200),
    lockPosition: source.lockPosition ?? DEFAULT_SETTINGS.lockPosition,
    offsetMs: clamp(source.offsetMs ?? DEFAULT_SETTINGS.offsetMs, -10000, 10000),
    shortcutEnabled: source.shortcutEnabled ?? DEFAULT_SETTINGS.shortcutEnabled,
    shortcut:
      typeof source.shortcut === "string" && source.shortcut.trim()
        ? source.shortcut.trim()
        : DEFAULT_SETTINGS.shortcut,
    unlockShortcut:
      typeof source.unlockShortcut === "string" && source.unlockShortcut.trim()
        ? source.unlockShortcut.trim()
        : DEFAULT_SETTINGS.unlockShortcut,
  };
};

// ==================== 时间 / 歌词工具 ====================

const getEstimatedPlaybackMs = (playback) => {
  if (!playback) return 0;
  const baseMs = Math.max(0, Number(playback.currentTime || 0) * 1000);
  if (!playback.isPlaying) return baseMs;
  const updatedAt = Number(playback.updatedAt || Date.now());
  const playbackRate = Math.max(0.1, Number(playback.playbackRate || 1));
  const elapsedMs = Math.max(0, Date.now() - updatedAt) * playbackRate;
  const durationMs = Math.max(0, Number(playback.duration || 0) * 1000);
  const seekMs = baseMs + elapsedMs;
  return durationMs > 0 ? Math.min(seekMs, durationMs) : seekMs;
};

const getLyricSeekMs = (snapshot) =>
  getEstimatedPlaybackMs(snapshot?.playback) + Number(snapshot?.lyric?.timeOffset || 0);

const getLineStartMs = (line) => {
  const charStart = line?.characters?.[0]?.startTime;
  if (Number.isFinite(charStart)) return charStart;
  return Math.round((Number(line?.time) || 0) * 1000);
};

const getLineProgress = (line, lineIndex, allLines, seekMs) => {
  if (!line || !allLines?.length) return 0;
  const lineStart = getLineStartMs(line);
  const chars = line.characters || [];
  let lineEnd = chars.length > 0 ? chars[chars.length - 1]?.endTime ?? 0 : 0;
  if (!lineEnd || lineEnd <= lineStart) {
    const nextIdx = lineIndex + 1;
    lineEnd = nextIdx < allLines.length ? getLineStartMs(allLines[nextIdx]) : lineStart + 5000;
  }
  const duration = Math.max(lineEnd - lineStart, 1);
  return Math.max(0, Math.min(1, (seekMs - lineStart) / duration));
};

const calculateLineIndex = (lines, seekMs) => {
  if (!Array.isArray(lines) || lines.length === 0) return -1;
  let index = -1;
  let low = 0;
  let high = lines.length - 1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (seekMs >= getLineStartMs(lines[mid])) {
      index = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return index;
};

// 过滤正则缓存，避免每帧重新编译
let _filterRegexCache = null;
let _filterRegexSource = "";

const findNextVisibleIndex = (fromIndex, lines, settings) => {
  if (!settings.filterEnabled || !settings.filterPatterns?.trim()) return fromIndex;
  if (!Array.isArray(lines) || lines.length === 0) return fromIndex;
  if (fromIndex < 0) fromIndex = 0;

  if (_filterRegexSource !== settings.filterPatterns) {
    try {
      _filterRegexCache = new RegExp(settings.filterPatterns, "i");
    } catch {
      _filterRegexCache = null;
    }
    _filterRegexSource = settings.filterPatterns;
  }
  const regex = _filterRegexCache;
  if (!regex) return fromIndex;

  for (let i = fromIndex; i < lines.length; i += 1) {
    if (!regex.test(String(lines[i]?.text ?? ""))) return i;
  }
  return lines.length - 1;
};

const isYrcLine = (line) => (line?.characters?.length ?? 0) > 1;

const getSecondaryText = (lyric, line, nextLine, settings) => {
  if (!line) return null;
  const translated = String(line.translated ?? "").trim();
  if (settings.showTranslation && lyric?.wantTranslation && lyric?.hasTranslation && translated) {
    return { text: translated, type: "translation" };
  }
  const romanized = String(line.romanized ?? line.romanization ?? "").trim();
  if (settings.showRomanization && lyric?.wantRomanization && lyric?.hasRomanization && romanized) {
    return { text: romanized, type: "romanization" };
  }
  return null;
};

/** 相对亮度，用于自动给描边选黑/白 */
const isLightColor = (hex) => {
  const m = String(hex || "").replace("#", "");
  if (m.length !== 6) return false;
  const r = parseInt(m.slice(0, 2), 16);
  const g = parseInt(m.slice(2, 4), 16);
  const b = parseInt(m.slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 > 160;
};

// ==================== 入口 ====================

export function activateWindow(ctx) {
  const { h, createApp, ref, reactive, computed, watch, onMounted, onBeforeUnmount, nextTick } = ctx.vue;

  const App = {
    setup() {
      const settings = reactive({ ...DEFAULT_SETTINGS });
      const snapshot = ref(null);
      const indexRef = ref(-1);
      const hovered = ref(false);
      const volume = ref(100);
      const lockHint = ref(false);

      let volumeTimer = null;
      let lockHintTimer = null;

      let snapshotDispose = null;
      let clockTimer = null;
      let channel = null;
      let heartbeatTimer = null;
      let settingsSyncTimer = null;
      let lastSettingsHash = "";
      let receivedFromChannel = false;

      // ============ 音量（读取宿主 player 状态） ============
      const readVolume = async () => {
        try {
          const state = await window.electron?.player?.getState?.();
          if (state && Number.isFinite(Number(state.volume))) {
            volume.value = Math.round(Number(state.volume));
          }
        } catch {
          /* ignore */
        }
      };

      const applyVolume = (next) => {
        const value = Math.round(clamp(next, 0, 100));
        volume.value = value;
        sendCommand({ type: "setVolume", value });
      };

      // ============ 锁定提示 ============
      const flashLockHint = () => {
        lockHint.value = true;
        if (lockHintTimer) clearTimeout(lockHintTimer);
        lockHintTimer = setTimeout(() => {
          lockHintTimer = null;
          lockHint.value = false;
        }, 3200);
      };

      // 逐字填色 DOM
      let activeLineIndex = -1;
      let activeCharEls = [];
      let activeWholeSpan = null;

      // 行元素（绝对索引 → DOM）
      const lineEls = new Map();
      let viewportEl = null;
      let linesEl = null;

      // ============ 悬停状态机 ============
      let hoverTimer = null;
      let leaveDebounce = null;
      let hoverModeActive = false;

      const refreshIgnoreMouse = (lock) => {
        if (!lock || hoverModeActive) {
          ctx.window.setIgnoreMouseEvents(false);
        } else {
          ctx.window.setIgnoreMouseEvents(true, { forward: true });
        }
      };

      const enterHoverMode = () => {
        if (leaveDebounce) {
          clearTimeout(leaveDebounce);
          leaveDebounce = null;
        }
        hovered.value = true;
        if (hoverModeActive) return;
        hoverModeActive = true;
        refreshIgnoreMouse(settings.lockPosition);
        if (settings.lockPosition) ctx.window.setIgnoreMouseEvents(false);
      };

      const leaveHoverMode = () => {
        if (leaveDebounce) return;
        leaveDebounce = setTimeout(() => {
          leaveDebounce = null;
          hovered.value = false;
          hoverModeActive = false;
          if (settings.lockPosition) ctx.window.setIgnoreMouseEvents(true, { forward: true });
        }, 160);
      };

      const onRootEnter = () => {
        if (hoverTimer) return;
        hoverTimer = setTimeout(() => {
          hoverTimer = null;
          enterHoverMode();
        }, 80);
      };

      const onRootLeave = () => {
        if (hoverTimer) {
          clearTimeout(hoverTimer);
          hoverTimer = null;
        }
        leaveHoverMode();
      };

      const onDocMouseLeave = () => {
        if (hoverTimer) {
          clearTimeout(hoverTimer);
          hoverTimer = null;
        }
        leaveHoverMode();
      };

      // ============ 手动拖拽 ============
      // 弃用 -webkit-app-region: drag（会吞掉鼠标事件），改为 pointer 事件 +
      // ctx.window.move，这样悬停控制栏、点击按钮、拖动窗口可以同时存在。
      let dragState = null;

      // 注意：这里必须同步拿到窗口原点。早先用 await ctx.window.getBounds()，
      // 若用户在 await 期间就松手，dragState 会在 mouseup 之后才被赋值、永远清不掉，
      // 之后每次 mousemove 都会把窗口乱拖。window.screenX/screenY 是同步的窗口位置，改用它们。
      const onRootPointerDown = (event) => {
        if (settings.lockPosition) return;
        if (event.button !== 0) return;
        if (event.target?.closest?.(".fl-btn, .fl-vol, .fl-vol-wrap")) return;
        dragState = {
          pointerId: event.pointerId,
          startX: event.screenX,
          startY: event.screenY,
          originX: Number(window.screenX) || 0,
          originY: Number(window.screenY) || 0,
          moved: false,
        };
        try {
          event.currentTarget.setPointerCapture?.(event.pointerId);
        } catch {
          /* ignore */
        }
      };

      const onRootPointerMove = (event) => {
        if (!dragState) return;
        if (event.pointerId !== undefined && dragState.pointerId !== event.pointerId) return;
        const dx = event.screenX - dragState.startX;
        const dy = event.screenY - dragState.startY;
        if (!dragState.moved) {
          if (Math.abs(dx) + Math.abs(dy) < 3) return;
          dragState.moved = true;
        }
        ctx.window.move?.({ x: Math.round(dragState.originX + dx), y: Math.round(dragState.originY + dy) });
      };

      const endRootDrag = (event) => {
        if (!dragState) return;
        try {
          event.currentTarget.releasePointerCapture?.(dragState.pointerId);
        } catch {
          /* ignore */
        }
        dragState = null;
      };

      // 兜底：指针在窗口外释放或事件丢失时，也要清掉拖拽状态
      const onDocumentPointerUp = () => {
        dragState = null;
      };

      // ============ 设置同步 ============

      const setupChannel = () => {
        if (typeof BroadcastChannel !== "function") return;
        channel = new BroadcastChannel(CHANNEL_NAME);
        channel.onmessage = (event) => {
          const payload = event.data;
          if (!payload) return;
          if (payload.type === "settings") {
            receivedFromChannel = true;
            Object.assign(settings, normalizeSettings(payload.settings));
            if (settingsSyncTimer) {
              clearInterval(settingsSyncTimer);
              settingsSyncTimer = null;
            }
            nextTick(() => measureAndScroll(true));
          }
        };
        channel.postMessage({ type: "settings-request" });
      };

      // ============ 逐字填色 ============

      const updateFill = (seekMs) => {
        const lines = snapshot.value?.lyric?.lines ?? [];
        const line = lines[indexRef.value] ?? null;
        if (!line) return;

        if (isYrcLine(line)) {
          const chars = line.characters || [];
          for (let i = 0; i < activeCharEls.length; i += 1) {
            const el = activeCharEls[i];
            const char = chars[i];
            if (!el || !char) continue;
            const duration = Math.max((char.endTime || 0) - (char.startTime || 0), 0.001);
            const progress = Math.max(Math.min((seekMs - (char.startTime || 0)) / duration, 1), 0);
            el.style.backgroundPositionX = `${100 - progress * 100}%`;
          }
          return;
        }

        if (activeWholeSpan) {
          const progress = getLineProgress(line, indexRef.value, lines, seekMs);
          activeWholeSpan.style.backgroundPositionX = `${100 - progress * 100}%`;
        }
      };

      // ============ 滚动 ============

      const measureAndScroll = (immediate = false) => {
        if (!linesEl || !viewportEl) return;
        const lines = snapshot.value?.lyric?.lines ?? [];
        const idx = indexRef.value;

        // 全部行元素铺满容器后，按当前行居中
        if (idx < 0 || !lineEls.size) {
          linesEl.style.transform = "translateY(0px)";
          return;
        }

        const current = lineEls.get(idx);
        if (!current) return;

        const seekMs = getLyricSeekMs(snapshot.value) + Number(settings.offsetMs || 0);
        const progress = getLineProgress(lines[idx], idx, lines, seekMs);

        const nextIdx = findNextVisibleIndex(idx + 1, lines, settings);
        const next = lineEls.get(nextIdx) ?? null;

        const centerOf = (el) => el.offsetTop + el.offsetHeight / 2;
        const c = centerOf(current);
        const n = next ? centerOf(next) : c + current.offsetHeight;
        const target = c + (n - c) * progress;

        const centerY = viewportEl.clientHeight / 2;
        linesEl.style.transition = immediate ? "none" : "transform 120ms linear";
        linesEl.style.transform = `translateY(${Math.round(centerY - target)}px)`;
      };

      const tick = () => {
        const snap = snapshot.value;
        if (!snap) return;
        const lines = snap.lyric?.lines ?? [];
        const seekMs = getLyricSeekMs(snap) + Number(settings.offsetMs || 0);

        const raw = calculateLineIndex(lines, seekMs + LOOKAHEAD_MS);
        const nextIndex = raw >= 0 ? findNextVisibleIndex(raw, lines, settings) : -1;
        if (nextIndex !== indexRef.value) indexRef.value = nextIndex;

        updateFill(seekMs);
        measureAndScroll();
      };

      // ============ 渲染 ============

      const lines = computed(() => snapshot.value?.lyric?.lines ?? []);
      const currentIndex = computed(() => indexRef.value);

      const rootStyle = computed(() => ({
        "--fl-font-size": `${settings.fontSize}px`,
        "--fl-letter-spacing": `${settings.letterSpacing}px`,
        "--fl-line-height": String(settings.lineSpacing),
        "--fl-played": settings.playedColor,
        "--fl-unplayed": settings.unplayedColor,
        fontFamily: settings.fontFamily || undefined,
        fontWeight: settings.bold ? "700" : "400",
        textAlign: settings.align,
        opacity: String(settings.opacity / 100),
      }));

      const shadowStyle = computed(() => {
        if (!settings.textShadow) return undefined;
        const dark = isLightColor(settings.unplayedColor) || isLightColor(settings.playedColor);
        return dark
          ? "0 2px 12px rgba(0, 0, 0, 0.75), 0 0 1px rgba(0, 0, 0, 0.9)"
          : "0 2px 12px rgba(0, 0, 0, 0.45)";
      });

      const renderLine = (line, i) => {
        const isActive = i === currentIndex.value;
        const isPast = i < currentIndex.value;
        const secondary = getSecondaryText(snapshot.value?.lyric, line, null, settings);
        const text = String(line?.text ?? "").trim();

        const bgImage = `linear-gradient(to right, ${settings.playedColor} 50%, ${settings.unplayedColor} 50%)`;

        let mainNode;
        if (isActive && isYrcLine(line)) {
          const chars = line.characters || [];
          if (activeLineIndex !== i) {
            activeLineIndex = i;
            activeCharEls = new Array(chars.length).fill(null);
            activeWholeSpan = null;
          }
          mainNode = chars.map((char, ci) =>
            h(
              "span",
              {
                key: ci,
                class: "fl-char",
                style: {
                  backgroundImage: bgImage,
                  backgroundPositionX: `${100 - Math.max(
                    Math.min(
                      (getLyricSeekMs(snapshot.value) +
                        Number(settings.offsetMs || 0) -
                        (char.startTime || 0)) /
                        Math.max((char.endTime || 0) - (char.startTime || 0), 0.001),
                      1,
                    ),
                    0,
                  ) * 100}%`,
                },
                ref: (el) => {
                  if (el) activeCharEls[ci] = el;
                },
              },
              char.text || "",
            ),
          );
        } else if (isActive) {
          if (activeLineIndex !== i) {
            activeLineIndex = i;
            activeCharEls = [];
            activeWholeSpan = null;
          }
          mainNode = h(
            "span",
            {
              class: "fl-char",
              style: {
                backgroundImage: bgImage,
                backgroundPositionX: "100%",
              },
              ref: (el) => {
                if (el) activeWholeSpan = el;
              },
            },
            text,
          );
        } else {
          mainNode = text;
        }

        return h(
          "div",
          {
            key: i,
            class: [
              "fl-line",
              isActive ? "is-active" : "",
              isPast ? "is-past" : "",
            ],
            style: { textShadow: shadowStyle.value },
            ref: (el) => {
              if (el) lineEls.set(i, el);
              else lineEls.delete(i);
            },
          },
          [
            h("div", { class: "fl-main" }, Array.isArray(mainNode) ? mainNode : [mainNode]),
            secondary
              ? h(
                  "div",
                  { class: ["fl-sub", `is-${secondary.type}`] },
                  secondary.text,
                )
              : null,
          ],
        );
      };

      const iconLock = (open) =>
        h(
          "svg",
          {
            width: 15,
            height: 15,
            viewBox: "0 0 24 24",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": 2,
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          },
          [
            h("rect", { x: 5, y: 11, width: 14, height: 10, rx: 2 }),
            h("path", { d: open ? "M8 11V7a4 4 0 0 1 7.8-1" : "M8 11V7a4 4 0 0 1 8 0v4" }),
          ],
        );

      const iconHeart = (liked) =>
        h(
          "svg",
          {
            width: 16,
            height: 16,
            viewBox: "0 0 24 24",
            fill: liked ? "#ff2d55" : "none",
            stroke: liked ? "#ff2d55" : "currentColor",
            "stroke-width": 2,
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          },
          [
            h("path", {
              d: "M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z",
            }),
          ],
        );

      const iconSvg = (paths, filled = true) =>
        h(
          "svg",
          {
            width: 16,
            height: 16,
            viewBox: "0 0 24 24",
            fill: filled ? "currentColor" : "none",
            stroke: filled ? "none" : "currentColor",
            "stroke-width": 2,
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          },
          paths.map((d) => h("path", { d })),
        );

      const iconPrev = () => iconSvg(["M19 20 9 12l10-8v16z", "M5 4h2.5v16H5z"]);
      const iconNext = () => iconSvg(["M5 4l10 8-10 8V4z", "M16.5 4H19v16h-2.5z"]);
      const iconPlay = () => iconSvg(["M8 5v14l11-7z"]);
      const iconPause = () => iconSvg(["M7 4h4v16H7z", "M14 4h4v16h-4z"]);

      // 音量图标：0 为静音状态
      const iconVolume = (value) =>        h(
          "svg",
          {
            width: 16,
            height: 16,
            viewBox: "0 0 24 24",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": 2,
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          },
          [
            h("path", { d: "M11 5 6 9H3v6h3l5 4V5z" }),
            Number(value) <= 0
              ? h("path", { d: "M17 9l4 6M21 9l-4 6" })
              : [
                  h("path", { d: "M15.5 8.5a5 5 0 0 1 0 7" }),
                  h("path", { d: "M18.5 5.5a9 9 0 0 1 0 13" }),
                ],
          ],
        );

      const toggleLock = async () => {
        const next = !settings.lockPosition;
        settings.lockPosition = next;
        refreshIgnoreMouse(next);
        if (next) flashLockHint();
        try {
          const saved = await ctx.storage.get(STORAGE_KEY);
          await ctx.storage.set(STORAGE_KEY, { ...(saved || {}), lockPosition: next });
          channel?.postMessage({
            type: "settings",
            settings: normalizeSettings({ ...(saved || {}), ...settings, lockPosition: next }),
          });
        } catch {
          /* ignore */
        }
      };

      const isLiked = computed(() => snapshot.value?.playback?.isFavorite ?? false);
      const isPlaying = computed(() => snapshot.value?.playback?.isPlaying ?? false);

      // 宿主 nowPlaying.command 是 ipcRenderer.send（返回 undefined），
      // 优先走 invokeCommand，拿不到再退回 fire-and-forget 的 command。
      const sendCommand = (type) => {
        const api = ctx.nowPlaying;
        if (!api) return;
        try {
          if (typeof api.invokeCommand === "function") {
            const r = api.invokeCommand(type);
            if (r && typeof r.catch === "function") r.catch(() => {});
            return;
          }
          api.command(type);
        } catch {
          /* ignore */
        }
      };

      // ============ 生命周期 ============

      onMounted(async () => {
        setupChannel();

        snapshot.value = await ctx.nowPlaying.getSnapshot();
        snapshotDispose = ctx.nowPlaying.onSnapshot((next) => {
          snapshot.value = next;
          nextTick(() => measureAndScroll(true));
        });

        clockTimer = setInterval(tick, CLOCK_INTERVAL_MS);
        void readVolume();
        volumeTimer = setInterval(readVolume, 1500);

        if (!receivedFromChannel) {
          try {
            const saved = await ctx.storage.get(STORAGE_KEY);
            if (saved && typeof saved === "object") Object.assign(settings, normalizeSettings(saved));
          } catch {
            /* ignore */
          }
        }

        // BroadcastChannel 不可用时的兜底：轮询 storage
        settingsSyncTimer = setInterval(async () => {
          if (receivedFromChannel) return;
          try {
            const saved = await ctx.storage.get(STORAGE_KEY);
            if (!saved || typeof saved !== "object") return;
            const hash = JSON.stringify(saved);
            if (hash === lastSettingsHash) return;
            lastSettingsHash = hash;
            Object.assign(settings, normalizeSettings(saved));
            nextTick(() => measureAndScroll(true));
          } catch {
            /* ignore */
          }
        }, 1000);

        heartbeatTimer = setInterval(() => {
          try {
            channel?.postMessage({ type: "heartbeat", ts: Date.now() });
          } catch {
            /* ignore */
          }
        }, HEARTBEAT_MS);

        document.addEventListener("mouseleave", onDocMouseLeave);
        document.addEventListener("pointerup", onDocumentPointerUp, true);

        ctx.window.setAlwaysOnTop(true, "screen-saver");
        refreshIgnoreMouse(settings.lockPosition);

        requestAnimationFrame(() => {
          document.documentElement.classList.add("fl-visible");
          nextTick(() => measureAndScroll(true));
        });
      });

      onBeforeUnmount(() => {
        snapshotDispose?.();
        if (clockTimer) clearInterval(clockTimer);
        if (volumeTimer) clearInterval(volumeTimer);
        if (lockHintTimer) clearTimeout(lockHintTimer);
        if (settingsSyncTimer) clearInterval(settingsSyncTimer);
        if (heartbeatTimer) clearInterval(heartbeatTimer);
        if (hoverTimer) clearTimeout(hoverTimer);
        if (leaveDebounce) clearTimeout(leaveDebounce);
        document.removeEventListener("mouseleave", onDocMouseLeave);
        document.removeEventListener("pointerup", onDocumentPointerUp, true);
        channel?.close();
      });

      const stopWatchLock = watch(
        () => settings.lockPosition,
        (lock) => {
          refreshIgnoreMouse(lock);
        },
      );
      onBeforeUnmount(() => stopWatchLock());

      const stopWatchLayout = watch(
        () => [
          settings.fontSize,
          settings.lineSpacing,
          settings.lineCount,
          settings.verticalPosition,
          settings.showTranslation,
          settings.showRomanization,
        ],
        () => nextTick(() => measureAndScroll(true)),
      );
      onBeforeUnmount(() => stopWatchLayout());

      return () => {
        const snap = snapshot.value;
        const allLines = lines.value;
        const hasLines = allLines.length > 0;
        const showEmpty = !hasLines;

        const controls =
          settings.showControls && hovered.value && !settings.lockPosition
            ? h("div", { class: "fl-controls" }, [
                h(
                  "button",
                  {
                    class: ["fl-btn", "fl-btn-icon"],
                    title: "上一首",
                    onClick: (e) => {
                      e.stopPropagation();
                      sendCommand("previousTrack");
                    },
                  },
                  iconPrev(),
                ),
                h(
                  "button",
                  {
                    class: ["fl-btn", "fl-btn-play"],
                    title: isPlaying.value ? "暂停" : "播放",
                    onClick: (e) => {
                      e.stopPropagation();
                      sendCommand("togglePlayback");
                    },
                  },
                  isPlaying.value ? iconPause() : iconPlay(),
                ),
                h(
                  "button",
                  {
                    class: ["fl-btn", "fl-btn-icon"],
                    title: "下一首",
                    onClick: (e) => {
                      e.stopPropagation();
                      sendCommand("nextTrack");
                    },
                  },
                  iconNext(),
                ),
                h(
                  "button",
                  {
                    class: ["fl-btn", "fl-btn-icon"],
                    title: isLiked.value ? "取消喜欢" : "喜欢",
                    onClick: (e) => {
                      e.stopPropagation();
                      sendCommand("toggleFavorite");
                    },
                  },
                  iconHeart(isLiked.value),
                ),
                h(
                  "button",
                  {
                    class: ["fl-btn", "fl-btn-icon"],
                    title: settings.lockPosition ? "解锁（可拖动）" : "锁定（鼠标穿透）",
                    onClick: (e) => {
                      e.stopPropagation();
                      toggleLock();
                    },
                  },
                  iconLock(!settings.lockPosition),
                ),
                settings.showVolume
                  ? h("div", { class: "fl-vol-wrap" }, [
                      h(
                        "button",
                        {
                          class: ["fl-btn", "fl-btn-icon"],
                          title:
                            volume.value <= 0 ? "取消静音" : `音量 ${volume.value}%（点击静音）`,
                          onClick: (e) => {
                            e.stopPropagation();
                            applyVolume(volume.value <= 0 ? 60 : 0);
                          },
                        },
                        iconVolume(volume.value),
                      ),
                      h("input", {
                        class: "fl-vol",
                        type: "range",
                        min: 0,
                        max: 100,
                        step: 1,
                        value: String(volume.value),
                        title: `音量 ${volume.value}%`,
                        onInput: (e) => applyVolume(Number(e.target.value)),
                        onPointerdown: (e) => e.stopPropagation(),
                      }),
                    ])
                  : null,
              ])
            : null;

        return h(
          "div",
          {
            class: [
              "fl-root",
              settings.verticalPosition === "top" ? "fl-vtop" : "",
              settings.verticalPosition === "bottom" ? "fl-vbottom" : "",
              hovered.value ? "is-hover" : "",
            ],
            style: rootStyle.value,
            onMouseenter: onRootEnter,
            onMouseleave: onRootLeave,
            onPointerdown: onRootPointerDown,
            onPointermove: onRootPointerMove,
            onPointerup: endRootDrag,
            onPointercancel: endRootDrag,
          },
          [
            h(
              "div",
              {
                class: "fl-viewport",
                ref: (el) => {
                  viewportEl = el;
                },
              },
              [
                h(
                  "div",
                  {
                    class: "fl-lines",
                    ref: (el) => {
                      linesEl = el;
                    },
                  },
                  showEmpty
                    ? [
                        h(
                          "div",
                          { class: "fl-empty" },
                          settings.emptyText ||
                            String(snap?.playback?.title || "") ||
                            "",
                        ),
                      ]
                    : allLines.map((line, i) => renderLine(line, i)),
                ),
              ],
            ),
            controls,
            lockHint.value
              ? h("div", { class: "fl-lock-hint" }, [
                  iconLock(false),
                  h(
                    "span",
                    null,
                    `已锁定 · 按 ${settings.unlockShortcut || "Ctrl+Alt+U"} 解锁`,
                  ),
                ])
              : null,
          ],
        );
      };
    },
  };

  const app = createApp(App);
  app.mount(ctx.container);
  ctx.dispose(() => app.unmount());
}