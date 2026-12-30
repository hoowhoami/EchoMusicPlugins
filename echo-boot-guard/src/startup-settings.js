import { SETTINGS_KEY } from "./constants.js";
import { normalizeSettings } from "./domain.js";
import { loadSettings } from "./settings.js";
import { applyStartupLocks } from "./startup-locks.js";

let persistQueue = Promise.resolve();

/**
 * 保存设置并立即应用启动锁；任何一步失败都回滚到保存前的设置并重新应用旧锁。
 * 返回 { ok, error?, settings }，UI 据此显示真实保存状态，避免“界面已改、系统没锁”的假成功。
 */
async function persistNow(ctx, next) {
  const clean = normalizeSettings(next);
  const previous = await loadSettings(ctx);
  try {
    await ctx.storage.set(SETTINGS_KEY, clean);
  } catch (err) {
    return { ok: false, error: "storage", settings: previous };
  }
  const result = await applyStartupLocks(ctx);
  if (!result || result.failed || result.unsupported) {
    try {
      await ctx.storage.set(SETTINGS_KEY, previous);
    } catch (err) {
      /* 回滚写入失败时仍重新应用旧锁，让运行态尽可能回到原值 */
    }
    await applyStartupLocks(ctx);
    return {
      ok: false,
      error: result && result.failed ? "apply-failed" : "unsupported",
      settings: previous,
    };
  }
  return { ok: true, settings: clean };
}

export function persistSettings(ctx, next) {
  const run = function () {
    return persistNow(ctx, next).catch(function () {
      return { ok: false, error: "apply-failed", settings: normalizeSettings(null) };
    });
  };
  const job = persistQueue.then(run, run);
  persistQueue = job.then(function () {}, function () {});
  return job;
}
