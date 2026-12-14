/**
 * 竖屏桌面歌词 · EchoMusic 插件主入口
 *
 * 职责：
 *  - 注册设置面板（EchoMusic 原生 UI 组件）
 *  - 管理 overlay 浮窗的显示 / 隐藏 / 尺寸 / 置顶
 *  - 通过 BroadcastChannel 把设置实时同步给浮窗
 *  - 注册全局显隐快捷键
 *
 * 常量与工具函数与 overlay.js 内联保持同步，修改时两边一起改。
 */

// ==================== 常量 ====================

const STORAGE_KEY = "settings";
const CHANNEL_NAME = "echo-plugin:floating-lyrics:settings";
const WINDOW_ID = "overlay";
const PLUGIN_ID = "floating-lyrics";
const SHORTCUT_ID = "toggle-overlay";
const UNLOCK_SHORTCUT_ID = "unlock-overlay";

const DEFAULT_SETTINGS = {
  enabled: true,

  // 歌词内容
  lineCount: 6,
  showTranslation: true,
  showRomanization: false,
  filterEnabled: false,
  filterPatterns: "作词|作曲|编曲|制作人|混音|母带|录音|和声|监制|出品|发行|版权|OP|SP|企划|统筹",
  emptyText: "竖屏桌面歌词",

  // 外观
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

  // 窗口
  windowWidth: 420,
  windowHeight: 700,
  lockPosition: false,
  offsetMs: 0,

  // 快捷键
  shortcutEnabled: true,
  shortcut: "Ctrl+Alt+L",
  unlockShortcutEnabled: true,
  unlockShortcut: "Ctrl+Alt+U",
};

// ==================== 工具 ====================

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
      typeof source.filterPatterns === "string"
        ? source.filterPatterns
        : DEFAULT_SETTINGS.filterPatterns,
    emptyText:
      typeof source.emptyText === "string" ? source.emptyText : DEFAULT_SETTINGS.emptyText,

    fontFamily: typeof source.fontFamily === "string" ? source.fontFamily : "",
    fontSize: clamp(source.fontSize ?? DEFAULT_SETTINGS.fontSize, 14, 96),
    bold: source.bold ?? DEFAULT_SETTINGS.bold,
    lineSpacing: clamp(source.lineSpacing ?? DEFAULT_SETTINGS.lineSpacing, 1, 3),
    letterSpacing: clamp(source.letterSpacing ?? DEFAULT_SETTINGS.letterSpacing, 0, 12),
    align: ["left", "center", "right"].includes(source.align) ? source.align : "center",
    verticalPosition: ["top", "center", "bottom"].includes(source.verticalPosition)
      ? source.verticalPosition
      : "center",
    playedColor:
      typeof source.playedColor === "string" ? source.playedColor : DEFAULT_SETTINGS.playedColor,
    unplayedColor:
      typeof source.unplayedColor === "string"
        ? source.unplayedColor
        : DEFAULT_SETTINGS.unplayedColor,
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
    unlockShortcutEnabled:
      source.unlockShortcutEnabled ?? DEFAULT_SETTINGS.unlockShortcutEnabled,
    unlockShortcut:
      typeof source.unlockShortcut === "string" && source.unlockShortcut.trim()
        ? source.unlockShortcut.trim()
        : DEFAULT_SETTINGS.unlockShortcut,
  };
};

// ==================== 模块状态 ====================

let state = null; // { settings, visible }
let channel = null;
let settingsDispose = null;
let lastWindowHeartbeat = 0;
let heartbeatMissCount = 0;
let watchdogTimer = null;
let applyingRemoteSettings = false;

const getShortcutsApi = () => {
  try {
    return window.electron?.shortcuts ?? null;
  } catch {
    return null;
  }
};

const broadcastSettings = () => {
  if (!channel || applyingRemoteSettings || !state) return;
  try {
    channel.postMessage({ type: "settings", settings: normalizeSettings({ ...state.settings }) });
  } catch (error) {
    console.warn("[floating-lyrics] 同步设置失败", error);
  }
};

// ==================== 窗口 ====================

const showOverlay = (ctx, options = {}) => {
  if (!state) return;
  const width = state.settings.windowWidth;
  const height = state.settings.windowHeight;
  ctx.windows.show(WINDOW_ID, {
    width,
    height,
    alwaysOnTop: true,
    ...options,
  });
  state.visible = true;
};

const hideOverlay = (ctx) => {
  ctx.windows.hide(WINDOW_ID);
  if (state) state.visible = false;
};

const toggleOverlay = (ctx) => {
  if (!state) return;
  if (state.visible) hideOverlay(ctx);
  else showOverlay(ctx);
};

/** 解锁：把 lockPosition 关掉并同步给浮窗（浮窗收到设置后恢复鼠标交互）。 */
const unlockOverlay = async (ctx, options = {}) => {
  if (!state) return;
  if (!state.visible) showOverlay(ctx);
  if (state.settings.lockPosition !== false) {
    state.settings.lockPosition = false;
    broadcastSettings();
    try {
      const saved = await ctx.storage.get(STORAGE_KEY);
      await ctx.storage.set(STORAGE_KEY, { ...(saved || {}), lockPosition: false });
    } catch {
      /* ignore */
    }
  }
  if (options.notify !== false) {
    ctx.toast.info?.("竖屏桌面歌词已解锁：可以拖动、点控制栏按钮");
  }
};

// ==================== 全局快捷键 ====================

let shortcutDispose = null;
let unlockShortcutDispose = null;

const unregisterShortcut = () => {
  if (shortcutDispose) {
    try {
      shortcutDispose();
    } catch {
      /* ignore */
    }
    shortcutDispose = null;
  } else {
    // 兜底：清理可能残留的裸 IPC 注册（旧版本或异常退出）
    const api = getShortcutsApi();
    if (api?.unregisterPluginGlobal) {
      try {
        Promise.resolve(
          api.unregisterPluginGlobal({ pluginId: PLUGIN_ID, registrationId: SHORTCUT_ID }),
        ).catch(() => {});
      } catch {
        /* ignore */
      }
    }
  }

  if (unlockShortcutDispose) {
    try {
      unlockShortcutDispose();
    } catch {
      /* ignore */
    }
    unlockShortcutDispose = null;
  } else {
    const api = getShortcutsApi();
    if (api?.unregisterPluginGlobal) {
      try {
        Promise.resolve(
          api.unregisterPluginGlobal({
            pluginId: PLUGIN_ID,
            registrationId: UNLOCK_SHORTCUT_ID,
          }),
        ).catch(() => {});
      } catch {
        /* ignore */
      }
    }
  }
};

/**
 * 注册系统级全局快捷键。
 * 优先使用宿主文档 API ctx.shortcuts.registerGlobal，返回 Promise<dispose>，
 * 注册失败会抛错（冲突 / 格式非法），插件卸载时宿主也会自动解绑。
 */
const registerShortcut = (ctx) => {
  unregisterShortcut();
  if (!ctx.shortcuts?.registerGlobal) return;

  if (state?.settings.shortcutEnabled) {
    const accelerator = state.settings.shortcut;
    Promise.resolve(ctx.shortcuts.registerGlobal(accelerator, () => toggleOverlay(ctx)))
      .then((dispose) => {
        shortcutDispose = typeof dispose === "function" ? dispose : null;
      })
      .catch((error) => {
        const message = error instanceof Error ? error.message : String(error || "");
        ctx.toast.warning(
          `全局快捷键 ${accelerator} 注册失败：${message || "已被系统或其他程序占用"}`,
        );
      });
  }

  // 解锁快捷键：锁定时鼠标穿透，只能靠它把浮窗解锁回来
  if (state?.settings.unlockShortcutEnabled) {
    const unlockAccelerator = state.settings.unlockShortcut;
    Promise.resolve(
      ctx.shortcuts.registerGlobal(unlockAccelerator, () => unlockOverlay(ctx)),
    )
      .then((dispose) => {
        unlockShortcutDispose = typeof dispose === "function" ? dispose : null;
      })
      .catch((error) => {
        const message = error instanceof Error ? error.message : String(error || "");
        ctx.toast.warning(
          `解锁快捷键 ${unlockAccelerator} 注册失败：${message || "已被系统或其他程序占用"}`,
        );
      });
  }
};

// ==================== 设置面板 ====================

const PREVIEW_BACKGROUNDS = [
  {
    id: "dark",
    label: "深色",
    css: "radial-gradient(120% 120% at 20% 0%, #1b2735 0%, #0b1016 55%, #05080c 100%)",
  },
  {
    id: "light",
    label: "亮色",
    css: "linear-gradient(160deg, #dfe9f3 0%, #ffffff 45%, #cfe3f0 100%)",
  },
  {
    id: "scene",
    label: "山景",
    css: "linear-gradient(180deg, #2a4a63 0%, #3f6d84 35%, #6f9a86 70%, #d9c7a2 100%)",
  },
];

const PREVIEW_SAMPLE = [
  { text: "晚风轻抚着山岗", sub: "The evening breeze touches the hills" },
  { text: "月色落在旧时光", sub: "Moonlight falls on the old days" },
  { text: "我把花开的地方", sub: "Where the flowers used to bloom" },
  { text: "写进给你的信上", sub: "I wrote into your letter" },
  { text: "等春天再说晚安", sub: "" },
  { text: "让故事慢慢生长", sub: "" },
];

const createPreviewComponent = (ctx) =>
  ctx.vue.defineComponent({
    name: "PortraitLyricsPreview",
    props: { settings: { type: Object, required: true } },
    setup(props) {
      const { h, computed, ref } = ctx.vue;
      const background = ref("dark");

      const lineCount = computed(() => {
        const value = Number(props.settings?.lineCount) || 8;
        return Math.max(3, Math.min(12, Math.round(value)));
      });

      const rows = computed(() => {
        const count = lineCount.value;
        const list = [];
        for (let i = 0; i < count; i += 1) list.push(PREVIEW_SAMPLE[i % PREVIEW_SAMPLE.length]);
        return list;
      });

      // 当前行落在窗口中间（与浮窗「垂直位置：居中」时一致）
      const activeIndex = computed(() => Math.floor((lineCount.value - 1) / 2));

      const stageStyle = computed(() => {
        const bg = PREVIEW_BACKGROUNDS.find((item) => item.id === background.value);
        return {
          background: bg ? bg.css : PREVIEW_BACKGROUNDS[0].css,
          justifyContent:
            props.settings?.verticalPosition === "top"
              ? "flex-start"
              : props.settings?.verticalPosition === "bottom"
                ? "flex-end"
                : "center",
        };
      });

      const textStyle = computed(() => {
        const fontSize = Number(props.settings?.fontSize) || 30;
        const lineSpacing = Number(props.settings?.lineSpacing) || 1.9;
        // 让预览里能把「显示行数」全部塞进固定高度的舞台：行多就整体缩小
        const stageHeight = 214;
        const fitScale = stageHeight / Math.max(fontSize * lineSpacing * lineCount.value, 1);
        const scale = Math.max(0.2, Math.min(0.62, fitScale));
        return {
          fontFamily: props.settings?.fontFamily || undefined,
          fontSize: `${Math.max(9, Math.round(fontSize * scale))}px`,
          fontWeight: props.settings?.bold ? "700" : "400",
          letterSpacing: `${Number(props.settings?.letterSpacing) || 0}px`,
          textAlign: props.settings?.align || "left",
          lineHeight: String(lineSpacing),
        };
      });

      const rowStyle = (index) => {
        const active = index === activeIndex.value;
        return {
          color: active
            ? props.settings?.playedColor || "#55aaff"
            : props.settings?.unplayedColor || "#9aa3af",
          opacity: active ? 1 : 0.5,
          transform: active ? "scale(1.06)" : "none",
          textShadow: props.settings?.textShadow && active ? "0 2px 12px rgba(0, 0, 0, 0.55)" : "none",
        };
      };

      return () =>
        h("div", { class: "fl-preview" }, [
          h("div", { class: "fl-preview-head" }, [
            h("span", { class: "fl-preview-title" }, "实时预览"),
            h(
              "div",
              { class: "fl-preview-bg-switch" },
              PREVIEW_BACKGROUNDS.map((item) =>
                h(
                  "button",
                  {
                    type: "button",
                    class: ["fl-preview-bg-btn", background.value === item.id ? "active" : ""],
                    onClick: () => {
                      background.value = item.id;
                    },
                  },
                  item.label,
                ),
              ),
            ),
            h("span", { class: "fl-preview-sync" }, "改动即时同步到浮窗"),
          ]),
          h("div", { class: "fl-preview-stage", style: stageStyle.value }, [
            h(
              "div",
              {
                class: "fl-preview-lines",
                style: { ...textStyle.value, opacity: String((Number(props.settings?.opacity) || 100) / 100) },
              },
              rows.value.map((row, index) =>
                h(
                  "div",
                  {
                    key: index,
                    class: ["fl-preview-row", index === activeIndex.value ? "is-active" : ""],
                    style: rowStyle(index),
                  },
                  [
                    h("span", { class: "fl-preview-main" }, row.text),
                    props.settings?.showTranslation && row.sub
                      ? h("span", { class: "fl-preview-sub" }, row.sub)
                      : null,
                  ],
                ),
              ),
            ),
          ]),
        ]);
    },
  });

const createSettingsComponent = (ctx) =>
  ctx.vue.defineComponent({
    name: "PortraitLyricsSettings",
    setup() {
      const { h, reactive, ref, watch, onMounted, defineAsyncComponent } = ctx.vue;

      const Button = defineAsyncComponent(ctx.ui.components.Button);
      const Input = defineAsyncComponent(ctx.ui.components.Input);
      const Slider = defineAsyncComponent(ctx.ui.components.Slider);
      const Switch = defineAsyncComponent(ctx.ui.components.Switch);
      const Preview = createPreviewComponent(ctx);

      const draft = reactive(normalizeSettings(state?.settings));
      const saving = ref(false);
      const message = ref("");
      const fonts = ref([]);

      watch(
        () => state?.settings,
        (settings) => {
          if (settings && !saving.value) Object.assign(draft, normalizeSettings(settings));
        },
        { deep: true },
      );

      onMounted(async () => {
        try {
          const all = await ctx.fonts.getAll();
          const list = Array.isArray(all)
            ? [...all].sort((a, b) => String(a).localeCompare(String(b), "zh"))
            : [];
          fonts.value = list;
        } catch {
          /* ignore */
        }
        try {
          const stored = await ctx.storage.get(STORAGE_KEY);
          if (stored && typeof stored === "object") Object.assign(draft, normalizeSettings(stored));
        } catch {
          /* ignore */
        }
      });

      // ---------- 即时生效 ----------
      // 可视化设置：改动后 260ms 自动保存并同步给浮窗，边调边看。
      let liveTimer = null;
      let pendingRevision = 0;

      const commitDraft = async ({ silent = true } = {}) => {
        const revision = ++pendingRevision;
        try {
          const next = normalizeSettings({ ...draft });
          await ctx.storage.set(STORAGE_KEY, next);
          await applySettings(ctx, next);
          if (revision !== pendingRevision) return;
          message.value = silent ? "已自动保存" : "设置已保存";
          if (!silent) ctx.toast.success("竖屏桌面歌词设置已保存");
        } catch (error) {
          const text = error instanceof Error ? error.message : "设置保存失败";
          message.value = text;
          ctx.toast.warning(text);
        }
      };

      const scheduleLiveApply = () => {
        if (liveTimer) clearTimeout(liveTimer);
        liveTimer = setTimeout(() => {
          liveTimer = null;
          void commitDraft({ silent: true });
        }, 260);
      };

      if (ctx.vue.onBeforeUnmount) {
        ctx.vue.onBeforeUnmount(() => {
          if (liveTimer) clearTimeout(liveTimer);
        });
      }

      const setDraftValue = (key, value) => {
        draft[key] = value;
        message.value = "同步中…";
        scheduleLiveApply();
      };

      const resetDraft = () => {
        Object.assign(draft, normalizeSettings(DEFAULT_SETTINGS));
        message.value = "已恢复默认";
        void commitDraft({ silent: true });
      };

      // ---------- 渲染辅助 ----------

      const renderSection = (title, description, children) =>
        h("section", { class: "fl-settings-section" }, [
          h("div", { class: "fl-settings-section-heading" }, [
            h("h3", title),
            description ? h("small", description) : null,
          ]),
          ...children.filter(Boolean),
        ]);

      const renderSwitchRow = (key, label, hint = "", options = {}) =>
        h("div", { class: ["fl-settings-row", options.primary ? "is-primary" : ""] }, [
          h("div", { class: "fl-settings-copy" }, [
            h("span", label),
            hint ? h("small", hint) : null,
          ]),
          h(Switch, {
            modelValue: Boolean(draft[key]),
            "onUpdate:modelValue": (value) => setDraftValue(key, Boolean(value)),
          }),
        ]);

      const renderSliderField = (key, label, options) =>
        h("label", { class: "fl-settings-field" }, [
          h("span", { class: "fl-settings-label" }, label),
          h(Slider, {
            modelValue: Number(draft[key]),
            min: options.min,
            max: options.max,
            step: options.step ?? 1,
            showValue: true,
            valueSuffix: options.suffix ?? "",
            class: "fl-settings-slider",
            "onUpdate:modelValue": (value) => setDraftValue(key, Number(value)),
          }),
        ]);

      const renderInputField = (key, label, placeholder = "") =>
        h("label", { class: "fl-settings-field" }, [
          h("span", { class: "fl-settings-label" }, label),
          h(Input, {
            modelValue: draft[key],
            placeholder,
            class: "fl-settings-input",
            "onUpdate:modelValue": (value) => setDraftValue(key, String(value ?? "")),
          }),
        ]);

      const renderColorField = (key, label) =>
        h("label", { class: "fl-settings-field" }, [
          h("span", { class: "fl-settings-label" }, label),
          h("div", { class: "fl-settings-color-row" }, [
            h("input", {
              type: "color",
              value: draft[key],
              class: "fl-settings-color-picker",
              onInput: (event) => setDraftValue(key, event.target.value),
            }),
            h(Input, {
              modelValue: draft[key],
              class: "fl-settings-input",
              "onUpdate:modelValue": (value) => setDraftValue(key, String(value ?? "")),
            }),
          ]),
        ]);

      const renderRadioGroup = (key, options) =>
        h(
          "div",
          { class: "fl-settings-radio-group" },
          options.map((opt) =>
            h(
              "button",
              {
                type: "button",
                class: ["fl-settings-radio-btn", draft[key] === opt.value ? "active" : ""],
                onClick: () => setDraftValue(key, opt.value),
              },
              opt.label,
            ),
          ),
        );

      const renderFontSelector = () =>
        h("label", { class: "fl-settings-field" }, [
          h("span", { class: "fl-settings-label" }, "字体"),
          h(
            "select",
            {
              class: "fl-settings-select",
              value: draft.fontFamily,
              onChange: (event) => setDraftValue("fontFamily", event.target.value),
            },
            [
              h("option", { value: "" }, "跟随全局字体"),
              ...fonts.value.map((font) =>
                h("option", { value: font, style: { fontFamily: font } }, font),
              ),
            ],
          ),
        ]);

      const renderButton = (label, props = {}) => h(Button, props, { default: () => label });

      return () =>
        h("div", { class: "fl-settings" }, [
          h(Preview, { settings: { ...draft } }),

          renderSection("启用", "控制桌面歌词浮窗的显示与全局快捷键", [
            renderSwitchRow("enabled", "启用竖屏桌面歌词", "", { primary: true }),
            renderSwitchRow("shortcutEnabled", "启用全局显隐快捷键", "在任意程序中按下即可显示 / 隐藏浮窗"),
            draft.shortcutEnabled ? renderInputField("shortcut", "快捷键", "例：Ctrl+Alt+L") : null,
            renderSwitchRow(
              "unlockShortcutEnabled",
              "启用解锁快捷键",
              "锁定（鼠标穿透）后唯一的解锁入口，务必保留",
            ),
            draft.unlockShortcutEnabled
              ? renderInputField("unlockShortcut", "解锁快捷键", "例：Ctrl+Alt+U")
              : null,
          ]),

          renderSection("歌词内容", "控制歌词行数与副文本", [
            renderSliderField("lineCount", "显示行数", { min: 3, max: 12, suffix: " 行" }),
            renderSwitchRow("showTranslation", "显示翻译", "歌词含翻译时在原文下方显示"),
            renderSwitchRow("showRomanization", "显示音译", "歌词含音译时在原文下方显示"),
            renderInputField("emptyText", "无歌词提示", "留空则不显示"),
            renderSwitchRow("filterEnabled", "启用歌词过滤", "隐藏匹配正则的行（制作信息等）"),
            draft.filterEnabled
              ? renderInputField("filterPatterns", "过滤正则", "例：作词|作曲|编曲")
              : null,
          ]),

          renderSection("外观", "字体、颜色、行距与透明度", [
            renderSliderField("fontSize", "字号", { min: 14, max: 96, suffix: "px" }),
            renderSliderField("lineSpacing", "行距", { min: 1, max: 3, step: 0.05, suffix: "×" }),
            renderSliderField("letterSpacing", "字间距", { min: 0, max: 12, step: 0.5, suffix: "px" }),
            renderSliderField("opacity", "整体不透明度", { min: 10, max: 100, suffix: "%" }),
            renderFontSelector(),
            h("label", { class: "fl-settings-field" }, [
              h("span", { class: "fl-settings-label" }, "对齐"),
              renderRadioGroup("align", [
                { label: "左对齐", value: "left" },
                { label: "居中", value: "center" },
                { label: "右对齐", value: "right" },
              ]),
            ]),
            h("label", { class: "fl-settings-field" }, [
              h("span", { class: "fl-settings-label" }, "垂直位置"),
              renderRadioGroup("verticalPosition", [
                { label: "靠上", value: "top" },
                { label: "居中", value: "center" },
                { label: "靠下", value: "bottom" },
              ]),
            ]),
            renderColorField("playedColor", "已播放颜色"),
            renderColorField("unplayedColor", "未播放颜色"),
            renderSwitchRow("bold", "加粗"),
            renderSwitchRow("textShadow", "文字阴影", "深色画面下更清晰"),
          ]),

          renderSection("窗口", "浮窗尺寸、锁定与时间偏移", [
            renderSliderField("windowWidth", "宽度", { min: 320, max: 3200, step: 10, suffix: "px" }),
            renderSliderField("windowHeight", "高度", { min: 96, max: 1200, step: 10, suffix: "px" }),
            renderSwitchRow(
              "lockPosition",
              "锁定窗口（鼠标穿透）",
              "锁定后鼠标点击穿透到下层窗口；解锁请按解锁快捷键",
            ),
            renderSwitchRow("showControls", "悬停显示控制栏", "鼠标移到浮窗上出现播放控制按钮"),
            renderSwitchRow("showVolume", "控制栏显示音量条", "在悬停控制栏里直接调节播放器音量"),
            renderSliderField("offsetMs", "歌词时间偏移", {
              min: -10000,
              max: 10000,
              step: 50,
              suffix: "ms",
            }),
            h(
              "div",
              { class: "fl-settings-hint" },
              "提示：浮窗位置由宿主记忆，拖动后会自动保存；按全局快捷键可随时隐藏。",
            ),
          ]),

          h("div", { class: "fl-settings-footer" }, [
            renderButton("恢复默认", {
              variant: "ghost",
              size: "xs",
              onClick: resetDraft,
            }),
            renderButton("重新同步到浮窗", {
              variant: "primary",
              size: "xs",
              onClick: () => {
                void commitDraft({ silent: false });
              },
            }),
            h(
              "span",
              { class: "fl-settings-message" },
              message.value || "改动即时生效，无需手动保存",
            ),
          ]),
        ]);
    },
  });

const registerSettings = (ctx) => {
  settingsDispose?.();
  settingsDispose = ctx.ui.settings.define({
    title: "竖屏桌面歌词",
    description: "桌面悬浮歌词：多行滚动、逐字填色、翻译/音译、悬停控制栏、鼠标穿透",
    component: createSettingsComponent(ctx),
  });
};

// ==================== 设置同步 ====================

const applySettings = async (ctx, values, options = {}) => {
  if (!state) return;
  const previous = state.settings;
  state.settings = normalizeSettings(values);

  if (options.broadcast !== false) broadcastSettings();

  const sizeChanged =
    previous.windowWidth !== state.settings.windowWidth ||
    previous.windowHeight !== state.settings.windowHeight;

  if (state.settings.enabled) {
    showOverlay(ctx);
    if (sizeChanged) showOverlay(ctx);
  } else {
    hideOverlay(ctx);
  }

  const shortcutChanged =
    previous.shortcut !== state.settings.shortcut ||
    previous.shortcutEnabled !== state.settings.shortcutEnabled ||
    previous.unlockShortcut !== state.settings.unlockShortcut ||
    previous.unlockShortcutEnabled !== state.settings.unlockShortcutEnabled;
  if (shortcutChanged) registerShortcut(ctx);
};

const setupSettingsChannel = (ctx) => {
  if (typeof BroadcastChannel !== "function") return;
  channel = new BroadcastChannel(CHANNEL_NAME);
  channel.onmessage = (event) => {
    const payload = event.data;
    if (!payload) return;
    if (payload.type === "heartbeat") {
      lastWindowHeartbeat = Date.now();
      heartbeatMissCount = 0;
      return;
    }
    if (payload.type === "settings-request") {
      broadcastSettings();
      return;
    }
    if (payload.type === "settings" && state) {
      applyingRemoteSettings = true;
      state.settings = normalizeSettings(payload.settings);
      applyingRemoteSettings = false;
    }
  };
};

// ==================== 生命周期 ====================

export async function activate(ctx) {
  state = ctx.vue.reactive({
    settings: normalizeSettings(await ctx.storage.get(STORAGE_KEY)),
    visible: false,
  });

  setupSettingsChannel(ctx);
  registerSettings(ctx);

  ctx.css.inject(
    `
.fl-settings {
  display: grid;
  gap: 14px;
  color: var(--color-text-main, var(--text-main, #f8fafc));
}

.fl-settings-section {
  display: grid;
  gap: 12px;
  border: 1px solid color-mix(in srgb, var(--color-text-main, #f8fafc) 12%, transparent);
  border-radius: 10px;
  background: color-mix(in srgb, var(--surface-elevated-base, #111827) 72%, transparent);
  padding: 14px;
}

.fl-settings-section-heading {
  display: grid;
  gap: 3px;
}

.fl-settings-section-heading h3 {
  margin: 0;
  font-size: 13px;
  font-weight: 760;
}

.fl-settings-section-heading small,
.fl-settings-copy small {
  color: var(--color-text-secondary, var(--text-secondary, rgba(148, 163, 184, 0.9)));
  font-size: 12px;
  line-height: 1.45;
}

.fl-settings-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
}

.fl-settings-row.is-primary {
  border-bottom: 1px solid color-mix(in srgb, var(--color-text-main, #f8fafc) 10%, transparent);
  padding-bottom: 10px;
}

.fl-settings-copy {
  display: grid;
  gap: 3px;
  min-width: 0;
}

.fl-settings-copy span,
.fl-settings-label {
  font-size: 13px;
  font-weight: 650;
}

.fl-settings-field {
  display: grid;
  gap: 8px;
}

.fl-settings-select {
  height: 36px;
  width: 100%;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--color-text-main, #f8fafc) 16%, transparent);
  background: color-mix(in srgb, var(--surface-elevated-base, #111827) 88%, transparent);
  color: inherit;
  font-size: 13px;
  outline: none;
}

.fl-settings-color-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.fl-settings-color-picker {
  width: 40px;
  height: 36px;
  padding: 2px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--color-text-main, #f8fafc) 16%, transparent);
  background: transparent;
  cursor: pointer;
}

.fl-settings-radio-group {
  display: flex;
  gap: 8px;
}

.fl-settings-radio-btn {
  flex: 1;
  height: 32px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--color-text-main, #f8fafc) 16%, transparent);
  background: transparent;
  color: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}

.fl-settings-radio-btn.active {
  background: color-mix(in srgb, var(--color-primary, #31cfa1) 18%, transparent);
  border-color: color-mix(in srgb, var(--color-primary, #31cfa1) 55%, transparent);
  color: var(--color-primary, #31cfa1);
  font-weight: 650;
}

.fl-settings-hint {
  font-size: 12px;
  line-height: 1.6;
  color: var(--color-text-secondary, var(--text-secondary, rgba(148, 163, 184, 0.9)));
}

.fl-settings-footer {
  display: flex;
  align-items: center;
  gap: 10px;
}

.fl-settings-message {
  font-size: 12px;
  color: var(--color-text-secondary, var(--text-secondary, rgba(148, 163, 184, 0.9)));
}

/* ---------- 预览 ---------- */
.fl-preview {
  position: sticky;
  top: 0;
  z-index: 3;
  display: grid;
  gap: 8px;
  padding: 10px 0 12px;
  background: linear-gradient(
    to bottom,
    var(--surface-elevated-base, #111827) 72%,
    transparent
  );
}

.fl-preview-head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.fl-preview-title {
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.06em;
  color: var(--color-text-main, var(--text-main, #f8fafc));
}

.fl-preview-bg-switch {
  display: inline-flex;
  gap: 4px;
  padding: 2px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--color-text-main, #f8fafc) 8%, transparent);
}

.fl-preview-bg-btn {
  border: none;
  cursor: pointer;
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 11px;
  color: var(--color-text-secondary, var(--text-secondary, rgba(148, 163, 184, 0.9)));
  background: transparent;
  transition: background 0.15s ease, color 0.15s ease;
}

.fl-preview-bg-btn.active {
  color: #0b1220;
  background: var(--color-primary, #31cfa1);
}

.fl-preview-sync {
  margin-left: auto;
  font-size: 11px;
  color: var(--color-text-secondary, var(--text-secondary, rgba(148, 163, 184, 0.8)));
}

.fl-preview-stage {
  position: relative;
  display: flex;
  align-items: center;
  overflow: hidden;
  min-height: 200px;
  max-height: 240px;
  border-radius: 12px;
  border: 1px solid color-mix(in srgb, var(--color-text-main, #f8fafc) 12%, transparent);
  padding: 14px 18px;
  transition: background 0.2s ease;
}

.fl-preview-lines {
  display: grid;
  width: 100%;
  transition: opacity 0.15s ease;
}

.fl-preview-row {
  display: grid;
  transform-origin: center left;
  transition: color 0.2s ease, opacity 0.2s ease, transform 0.2s ease;
}

.fl-preview-main {
  white-space: pre-wrap;
}

.fl-preview-sub {
  font-size: 0.62em;
  opacity: 0.75;
  margin-top: 0.1em;
}
`,
  );

  // 首次按设置决定是否显示
  if (state.settings.enabled) showOverlay(ctx);

  registerShortcut(ctx);

  // 浮窗看门狗：心跳丢失 3 次则重新显示
  watchdogTimer = setInterval(() => {
    if (!state?.settings.enabled) return;
    if (Date.now() - lastWindowHeartbeat > 6000) {
      heartbeatMissCount += 1;
      if (heartbeatMissCount >= 3) {
        heartbeatMissCount = 0;
        showOverlay(ctx);
      }
    }
  }, 2000);

  ctx.dispose(() => {
    if (watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
    unregisterShortcut();
    channel?.close();
    channel = null;
    settingsDispose?.();
    settingsDispose = null;
    state = null;
  });
}

export async function deactivate(ctx) {
  if (watchdogTimer) {
    clearInterval(watchdogTimer);
    watchdogTimer = null;
  }
  unregisterShortcut();
  channel?.close();
  channel = null;
  settingsDispose?.();
  settingsDispose = null;

  try {
    ctx.windows.hide(WINDOW_ID);
  } catch {
    /* ignore */
  }
  try {
    ctx.windows.close(WINDOW_ID);
  } catch {
    /* ignore */
  }
  state = null;
}
