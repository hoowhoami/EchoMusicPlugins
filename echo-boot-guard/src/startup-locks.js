import { loadSettings, lockModeLabel, planStartupLocks } from "./settings.js";

function infoToast(ctx, message) {
  try {
    if (ctx && ctx.toast && typeof ctx.toast.info === "function") ctx.toast.info(message);
  } catch (err) {
    /* 宿主不支持 info toast 时忽略提示 */
  }
}

async function enforceStartupLocks(ctx) {
  const settings = ctx && ctx.settings ? ctx.settings : null;
  if (!settings) return { changed: false, unsupported: false, failed: false };
  const saved = await loadSettings(ctx);
  const supportsDaily = typeof settings.updateDailyLaunch === "function";
  const plan = planStartupLocks(saved, settings, supportsDaily);
  let changed = false;

  if (plan.daily !== null) {
    let ok = true;
    try {
      const result = await settings.updateDailyLaunch({ enabled: plan.daily });
      if (result && result.ok === false) ok = false;
    } catch (err) {
      ok = false;
    }
    if (!ok) {
      infoToast(ctx, "更新启动锁定设置失败，请稍后重试");
      return { changed: false, unsupported: false, failed: true };
    }
    changed = true;
  }
  if (plan.autoLaunch !== null) {
    settings.autoLaunch = plan.autoLaunch;
    changed = true;
    try {
      if (typeof settings.syncAutoLaunch === "function") settings.syncAutoLaunch();
    } catch (err) {
      /* 本地开关已更新，同步异常不阻断其余锁定步骤 */
    }
  }
  if (plan.tray === true) {
    settings.startMinimized = true;
    changed = true;
    try {
      if (typeof settings.syncStartMinimized === "function") settings.syncStartMinimized();
    } catch (err) {
      /* 本地开关已更新，同步异常不阻断后续流程 */
    }
  }

  if (plan.unsupported) {
    infoToast(ctx, "当前客户端不支持每日定时启动，无法锁定为该方式");
  } else if (changed) {
    const parts = [];
    if (plan.daily !== null || plan.autoLaunch !== null) parts.push("自启动方式已锁定为" + lockModeLabel(plan.mode));
    if (plan.tray === true) parts.push("已锁定后台静默启动");
    infoToast(ctx, parts.join("，"));
  }
  return { changed: changed, unsupported: plan.unsupported, failed: false };
}

let lockQueue = Promise.resolve();

/** 串行执行一次启动设置同步；插件设置变更、宿主设置被改动、插件激活时都会走这里 */
export function applyStartupLocks(ctx) {
  const run = function () {
    return enforceStartupLocks(ctx).catch(function () {
      return { changed: false, unsupported: false, failed: true };
    });
  };
  lockQueue = lockQueue.then(run, run);
  return lockQueue;
}

/** 宿主设置被改动时恢复为插件设定的值（例如宿主里试图关掉开机自启、每日定时启动或最小化到托盘） */
export function watchStartupLocks(ctx) {
  const settings = ctx && ctx.settings ? ctx.settings : null;
  const vue = ctx && ctx.vue ? ctx.vue : null;
  if (!settings || !vue || typeof vue.watch !== "function") return;
  let stopWatch = null;
  try {
    stopWatch = vue.watch(
      function () {
        return [
          settings.autoLaunch,
          settings.startMinimized,
          !!(settings.dailyLaunch && settings.dailyLaunch.enabled === true),
        ];
      },
      function () {
        applyStartupLocks(ctx);
      },
      { flush: "post" },
    );
  } catch (err) {
    stopWatch = null;
  }
  if (typeof stopWatch === "function" && typeof ctx.dispose === "function") ctx.dispose(stopWatch);
}
