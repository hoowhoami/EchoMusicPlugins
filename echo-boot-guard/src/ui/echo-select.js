import ECHO_SELECT_CSS from "./select.css";

export const ECHO_SELECT_STYLE_ID = "echo-boot-guard-select-style";

export function ensureEchoSelectStyles() {
  if (typeof document === "undefined") return;
  if (document.getElementById(ECHO_SELECT_STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = ECHO_SELECT_STYLE_ID;
  style.textContent = ECHO_SELECT_CSS;
  (document.head || document.documentElement).appendChild(style);
}

/** 主程序同款下拉（自包含）：触发器 + Teleport 到 body 的浮层菜单 */
export function createEchoSelect(vue) {
  const h = vue.h;
  const ref = vue.ref;
  const nextTick = vue.nextTick || function (fn) { setTimeout(fn, 0); };

  return vue.defineComponent({
    name: "EchoBootGuardSelect",
    props: {
      modelValue: { type: String, required: true },
      options: { type: Array, required: true },
      ariaLabel: { type: String, default: "" },
      onChange: { type: Function, required: true },
    },
    setup(props) {
      const open = ref(false);
      const activeIndex = ref(-1);
      const triggerEl = ref(null);
      const menuEl = ref(null);
      const menuStyle = ref({});
      const listId = "echo-boot-guard-lock-options";

      const selectedIndex = function () {
        for (let i = 0; i < props.options.length; i += 1) {
          if (props.options[i].value === props.modelValue) return i;
        }
        return -1;
      };

      const selectedLabel = function () {
        const idx = selectedIndex();
        return idx >= 0 ? props.options[idx].label : (props.options[0] ? props.options[0].label : "");
      };

      const updatePosition = function () {
        const trigger = triggerEl.value;
        if (!trigger) return;
        const rect = trigger.getBoundingClientRect();
        const count = props.options.length;
        const menuHeight = 12 + count * 36 + Math.max(0, count - 1) * 2;
        const width = Math.min(480, Math.max(180, rect.width));
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const left = Math.max(12, Math.min(rect.right - width, vw - width - 12));
        let top = rect.bottom + 6;
        if (top + menuHeight > vh - 12) {
          const above = rect.top - 6 - menuHeight;
          top = above >= 12 ? above : Math.max(12, vh - menuHeight - 12);
        }
        menuStyle.value = { left: left + "px", top: top + "px", width: width + "px" };
      };

      const onDocPointerDown = function (e) {
        if (!open.value) return;
        const target = e.target;
        if (triggerEl.value && triggerEl.value.contains(target)) return;
        if (menuEl.value && menuEl.value.contains(target)) return;
        setOpen(false);
      };
      const onViewportChange = function () {
        if (open.value) updatePosition();
      };
      const bindGlobal = function () {
        document.addEventListener("pointerdown", onDocPointerDown, true);
        window.addEventListener("resize", onViewportChange);
        window.addEventListener("scroll", onViewportChange, true);
      };
      const unbindGlobal = function () {
        document.removeEventListener("pointerdown", onDocPointerDown, true);
        window.removeEventListener("resize", onViewportChange);
        window.removeEventListener("scroll", onViewportChange, true);
      };

      const setOpen = function (next) {
        if (open.value === next) return;
        open.value = next;
        if (next) {
          const idx = selectedIndex();
          activeIndex.value = idx >= 0 ? idx : 0;
          bindGlobal();
          nextTick(updatePosition);
        } else {
          activeIndex.value = -1;
          unbindGlobal();
        }
      };

      const focusTrigger = function () {
        if (triggerEl.value && typeof triggerEl.value.focus === "function") triggerEl.value.focus();
      };

      const closeAndFocus = function () {
        setOpen(false);
        focusTrigger();
      };

      const commit = function (index) {
        if (index < 0 || index >= props.options.length) return;
        const opt = props.options[index];
        props.onChange(opt.value);
        closeAndFocus();
      };

      const move = function (delta) {
        const len = props.options.length;
        if (!len) return;
        let idx = activeIndex.value;
        if (idx < 0) idx = selectedIndex();
        if (idx < 0) idx = 0;
        activeIndex.value = (idx + delta + len) % len;
      };

      const onTriggerKeydown = function (e) {
        if (e.key === "Tab") {
          setOpen(false);
          return;
        }
        if (e.key === "Escape") {
          if (open.value) {
            e.preventDefault();
            e.stopPropagation();
            closeAndFocus();
          }
          return;
        }
        if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") {
          e.preventDefault();
          e.stopPropagation();
          if (!open.value) {
            setOpen(true);
            return;
          }
          if (e.key === "Home") activeIndex.value = 0;
          else if (e.key === "End") activeIndex.value = props.options.length - 1;
          else move(e.key === "ArrowDown" ? 1 : -1);
          return;
        }
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          e.stopPropagation();
          if (!open.value) {
            setOpen(true);
            return;
          }
          commit(activeIndex.value);
        }
      };

      const icon = function (pathData) {
        return h("svg", {
          xmlns: "http://www.w3.org/2000/svg",
          width: 14,
          height: 14,
          viewBox: "0 0 24 24",
          "aria-hidden": "true",
          focusable: "false",
        }, [
          h("path", {
            d: pathData,
            fill: "none",
            stroke: "currentColor",
            "stroke-width": 2,
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          }),
        ]);
      };

      if (typeof vue.onBeforeUnmount === "function") {
        vue.onBeforeUnmount(function () {
          if (open.value) unbindGlobal();
        });
      }

      return function () {
        const trigger = h("button", {
          ref: triggerEl,
          type: "button",
          class: "ebg-select-trigger",
          role: "combobox",
          "aria-label": props.ariaLabel,
          "aria-haspopup": "listbox",
          "aria-expanded": open.value ? "true" : "false",
          "aria-controls": open.value ? listId : undefined,
          "aria-activedescendant": open.value && activeIndex.value >= 0
            ? listId + "-" + props.options[activeIndex.value].value
            : undefined,
          "data-state": open.value ? "open" : "closed",
          "data-ebg-select-trigger": props.ariaLabel,
          onClick: function () { setOpen(!open.value); },
          onKeydown: onTriggerKeydown,
        }, [
          h("span", { class: "ebg-select-value" }, selectedLabel()),
          h("span", { class: "ebg-select-arrow", "aria-hidden": "true" }, [icon("m6 9 6 6 6-6")]),
        ]);

        if (!open.value) return h("div", { class: "ebg-select-wrap" }, [trigger]);

        const items = [];
        for (let i = 0; i < props.options.length; i += 1) {
          const opt = props.options[i];
          const selected = opt.value === props.modelValue;
          const active = i === activeIndex.value;
          items.push(h("button", {
            key: opt.value,
            id: listId + "-" + opt.value,
            type: "button",
            role: "option",
            tabindex: "-1",
            class: {
              "ebg-select-item": true,
              "is-selected": selected,
              "is-active": active,
            },
            "aria-selected": selected ? "true" : "false",
            "data-ebg-select-option": opt.value,
            onMouseenter: function () { activeIndex.value = i; },
            onMousedown: function (e) { e.preventDefault(); },
            onClick: function () { commit(i); },
          }, [
            h("span", { class: "ebg-select-item-text" }, opt.label),
            h("span", { class: "ebg-select-item-check", "aria-hidden": "true" }, selected ? [icon("m5 12 5 5L20 7")] : []),
          ]));
        }

        const menu = vue.Teleport ? h(vue.Teleport, { to: "body" }, [
          h("div", {
            ref: menuEl,
            id: listId,
            class: "ebg-select-menu",
            style: menuStyle.value,
            role: "listbox",
            "aria-label": props.ariaLabel,
            onMouseleave: function () {
              const idx = selectedIndex();
              activeIndex.value = idx >= 0 ? idx : 0;
            },
          }, [h("div", { class: "ebg-select-list" }, items)]),
        ]) : null;

        return h("div", { class: "ebg-select-wrap" }, menu ? [trigger, menu] : [trigger]);
      };
    },
  });
}
