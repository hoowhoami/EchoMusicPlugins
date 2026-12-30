import {
  PLUGIN_DESCRIPTION, AUTO_START_LOCK_OPTIONS, REC_KEY, SETTINGS_KEY,
} from "../constants.js";
import { normalizeSettings, teamStatusText, dailyStatusText } from "../domain.js";
import { inspect } from "../inspect.js";
import { persistSettings } from "../startup-settings.js";
import { ensureEchoSelectStyles, createEchoSelect } from "./echo-select.js";

const ROW_STYLE = "display:flex;align-items:center;justify-content:space-between;gap:12px;padding:5px 0;";
const LABEL_STYLE = "font-size:13.5px;";

/** 退出倒计时四档（存储仍用秒） */
const OPTION_ROWS = [
  { key: "promptSec", label: "退出倒计时", choices: [[3, "3 秒"], [5, "5 秒"], [10, "10 秒"], [15, "15 秒"]] },
];

/* 四档按钮等宽，三行上下对齐 */
const PILL_BASE = "width:64px;box-sizing:border-box;padding:5px 0;text-align:center;" +
  "border-radius:8px;font:inherit;font-size:12.5px;cursor:pointer;";

function segStyle(active) {
  if (active) {
    return PILL_BASE + "border:1px solid transparent;background:var(--color-primary,#22c55e);color:var(--color-on-primary,#fff);font-weight:600;";
  }
  return PILL_BASE + "border:1px solid rgba(127,127,127,.3);background:transparent;color:inherit;opacity:.85;";
}


function switchStyle(on) {
  return "position:relative;flex:0 0 auto;width:38px;height:22px;padding:0;border:0;border-radius:11px;" +
    "cursor:pointer;transition:background .15s;background:" + (on ? "var(--color-primary,#22c55e)" : "rgba(127,127,127,.35)") + ";";
}

function knobStyle(on) {
  return "position:absolute;top:3px;left:" + (on ? "19px" : "3px") + ";width:16px;height:16px;" +
    "border-radius:50%;background:var(--color-on-primary,#fff);box-shadow:0 1px 2px rgba(0,0,0,.25);transition:left .15s;";
}

export function mountSettings(ctx) {
  ensureEchoSelectStyles();
  const ui = ctx.ui;
  const vue = ctx.vue || {};
  if (!ui || !ui.settings || typeof ui.settings.define !== "function") return;
  if (typeof vue.defineComponent !== "function" || typeof vue.h !== "function") return;
  const h = vue.h;
  const ref = vue.ref;
  const EchoSelect = createEchoSelect(vue);


  const Panel = vue.defineComponent({
    name: "EchoBootGuardSettings",
    setup() {
      const options = ref(normalizeSettings(null));
      const info = ref({});
      const more = ref(true);

      const load = function () {
        return inspect(ctx).then(function (v) {
          options.value = v.settings || normalizeSettings(null);
          info.value = v;
        }).catch(function () {});
      };
      load();

      const persist = function (next) {
        const clean = normalizeSettings(next);
        options.value = clean;
        return persistSettings(ctx, clean).then(function (result) {
          return load().then(function () {
            if (result && result.ok === false && result.error === "storage") {
              try { ctx.toast.info("保存设置失败，请稍后重试"); } catch (err) { /* 提示不可用时仍返回保存失败结果 */ }
            }
            return result;
          });
        }).catch(function () {
          return load();
        });
      };

      const choose = function (row, sec) {
        if (options.value[row.key] === sec) return Promise.resolve();
        const next = Object.assign({}, options.value);
        next[row.key] = sec;
        return persist(next);
      };

      const chooseLock = function (value) {
        if (options.value.autoStartLock === value) return Promise.resolve();
        const next = Object.assign({}, options.value);
        next.autoStartLock = value;
        return persist(next);
      };

      const toggleTray = function () {
        const next = Object.assign({}, options.value);
        next.lockTray = !next.lockTray;
        return persist(next);
      };

      const reset = function () {
        return ctx.storage.set(REC_KEY, {}).then(function () {
          return load();
        }).then(function () { ctx.toast.info("记录已重置"); }).catch(function () {});
      };

      const verdictText = function (v) {
        switch (v.verdict) {
          case "quit": return "已领完，准备退出";
          case "wait-team": return "等组队领VIP";
          case "wait-daily": return "等每日签到";
          case "wait-playing": return "播放中，先不退";
          case "skip-done": return "今日已退出过";
          case "skip-manual": return "手动打开，不介入";
          case "skip-idle": return "未启用领VIP插件，不介入";
          case "skip-unsupported":
          default:
            return "版本不支持，不介入";
        }
      };

      const optionRow = function (row) {
        const btns = [];
        for (let i = 0; i < row.choices.length; i += 1) {
          const sec = row.choices[i][0];
          const text = row.choices[i][1];
          const active = options.value[row.key] === sec;
          btns.push(h("button", {
            type: "button",
            role: "radio",
            "aria-checked": active ? "true" : "false",
            "aria-label": row.label + " " + text,
            style: segStyle(active),
            onClick: function () { choose(row, sec); },
          }, text));
        }
        return h("div", { style: ROW_STYLE }, [
          h("span", { style: LABEL_STYLE }, row.label),
          h("div", { role: "radiogroup", "aria-label": row.label, style: "display:flex;gap:6px;flex:0 0 auto;" }, btns),
        ]);
      };

      const autoStartLockRow = function () {
        return h("div", { style: ROW_STYLE }, [
          h("span", { style: LABEL_STYLE }, "锁定自启动方式"),
          h(EchoSelect, {
            modelValue: options.value.autoStartLock,
            options: AUTO_START_LOCK_OPTIONS,
            ariaLabel: "锁定自启动方式",
            onChange: chooseLock,
          }),
        ]);
      };

      const lockTrayRow = function () {
        const on = options.value.lockTray === true;
        return h("div", { style: ROW_STYLE }, [
          h("span", { style: LABEL_STYLE }, "锁定后台静默启动"),
          h("button", {
            type: "button",
            role: "switch",
            "aria-checked": on ? "true" : "false",
            "aria-label": "锁定后台静默启动",
            style: switchStyle(on),
            onClick: function () { toggleTray(); },
          }, [
            h("span", { "aria-hidden": "true", style: knobStyle(on) }),
          ]),
        ]);
      };

      const statusCell = function (label, value) {
        return h("div", {
          style: "display:flex;gap:6px;min-width:0;align-items:baseline;",
          title: label + "：" + value,
        }, [
          h("span", { style: "opacity:.6;flex:0 0 auto;" }, label),
          h("span", { style: "min-width:0;overflow-wrap:anywhere;" }, value),
        ]);
      };

      const smallBtn = function (text, onClick) {
        return h("button", {
          type: "button",
          onClick: onClick,
          style: "padding:4px 10px;border-radius:8px;border:1px solid rgba(127,127,127,.3);" +
            "background:transparent;color:inherit;font:inherit;font-size:12px;cursor:pointer;",
        }, text);
      };

      return function () {
        const v = info.value || {};
        const rows = [];
        rows.push(autoStartLockRow());
        rows.push(lockTrayRow());
        for (let i = 0; i < OPTION_ROWS.length; i += 1) rows.push(optionRow(OPTION_ROWS[i]));

        rows.push(h("div", {
          role: "button",
          tabindex: "0",
          "aria-expanded": more.value ? "true" : "false",
          style: "font-size:12px;opacity:.55;padding-top:6px;cursor:pointer;user-select:none;",
          onClick: function () { more.value = !more.value; },
          onKeydown: function (e) {
            if (e.key === "Enter" || e.key === " ") { e.preventDefault(); more.value = !more.value; }
          },
        }, "状态信息 " + (more.value ? "▲" : "▼")));

        if (more.value) {
          rows.push(h("div", {
            style: "display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 18px;font-size:12px;line-height:1.55;opacity:.72;",
          }, [
            statusCell("组队领VIP", teamStatusText(v)),
            statusCell("每日签到", dailyStatusText(v)),
            statusCell("当前判定", verdictText(v)),
            statusCell("上次退出", v.quitDate || "无"),
          ]));
          rows.push(h("div", { style: "display:flex;gap:8px;" }, [
            smallBtn("重新检查", function () { load(); }),
            smallBtn("重置记录", reset),
          ]));
        }

        return h("div", { style: "display:flex;flex-direction:column;gap:8px;" }, rows);
      };
    },
  });

  try {
    ui.settings.define({
      title: "VIP领完即退",
      description: PLUGIN_DESCRIPTION,
      component: Panel,
    });
  } catch (err) {
    /* 宿主不支持 ui.settings 或重复注册时忽略 */
  }
}
