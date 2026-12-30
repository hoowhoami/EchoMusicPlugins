import { REC_KEY, POLL_MS } from "./constants.js";
import { loadSettings } from "./settings.js";
import { todayKey, beijingDateKey, decide } from "./domain.js";
import { readAutoStarted, readSigninStates, isPlayingNow, quitApp } from "./context.js";
import { showPrompt } from "./prompt.js";
import { mountSettings } from "./ui/settings-panel.js";
import { applyStartupLocks, watchStartupLocks } from "./startup-locks.js";

async function bootstrap(ctx) {
  const settings = await loadSettings(ctx);
  const promptSec = settings.promptSec;

  const autoStarted = await readAutoStarted(ctx);

  const stored = (await ctx.storage.get(REC_KEY)) || {};
  const today = todayKey();
  if (stored.quitDate === today) return;
  if (autoStarted !== true) return;

  let timer = null;
  let stopped = false;
  let pending = false;

  const stop = function () {
    stopped = true;
    pending = false;
    if (timer !== null) { clearInterval(timer); timer = null; }
  };
  /* 只登记一次：stop 自己会清掉所有计时器，重试时不必再塞新的清理函数 */
  if (typeof ctx.dispose === "function") ctx.dispose(stop);

  const kill = function () {
    stop();
    ctx.storage.set(REC_KEY, { quitDate: today }).catch(function () {}).then(function () {
      quitApp(ctx);
    });
  };

  const arm = function () {
    if (pending || stopped) return;
    if (isPlayingNow(ctx)) return;
    pending = true;
    showPrompt(promptSec, function () {
      ctx.storage.set(REC_KEY, { quitDate: today }).catch(function () {}).then(function () {
        try { ctx.toast.info("好的，今天不再自动退出"); } catch (e) {}
      });
      stop();
    }, kill);
  };

  const check = async function () {
    if (stopped || pending) return;
    const states = await readSigninStates(ctx, beijingDateKey());
    const verdict = decide({
      autoStarted: autoStarted,
      quitDate: stored.quitDate || "",
      today: today,
      playing: isPlayingNow(ctx),
      teamEnabled: states.teamEnabled,
      teamCompleted: states.teamCompleted,
      dailyEnabled: states.dailyEnabled,
      dailyPending: states.dailyPending,
    });
    if (verdict === "quit") arm();
    else if (verdict.indexOf("skip-") === 0) stop();
  };

  await check();
  if (!stopped && !pending) timer = setInterval(check, POLL_MS);
}

export function activate(ctx) {
  mountSettings(ctx);
  watchStartupLocks(ctx);
  applyStartupLocks(ctx)
    .catch(function () {
      /* 静默失败，不影响应用本身 */
    })
    .then(function () {
      return bootstrap(ctx);
    })
    .catch(function () {
      /* 静默失败，不影响应用本身 */
    });
}

export function deactivate() {
  /* 定时器由 ctx.dispose 清理 */
}
