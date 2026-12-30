import { REC_KEY } from "./constants.js";
import { loadSettings } from "./settings.js";
import { todayKey, beijingDateKey, decide } from "./domain.js";
import { readAutoStarted, readSigninStates, isPlayingNow } from "./context.js";

export async function inspect(ctx) {
  const settings = await loadSettings(ctx);
  const stored = (await ctx.storage.get(REC_KEY)) || {};
  const today = todayKey();
  const autoStarted = await readAutoStarted(ctx);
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
  return {
    settings: settings,
    traceId: states.traceId,
    quitDate: stored.quitDate || "",
    autoStarted: autoStarted,
    teamPluginEnabled: states.teamPluginEnabled,
    teamAutoEnabled: states.teamAutoEnabled,
    teamEnabled: states.teamEnabled,
    teamStatus: states.teamStatus,
    teamCompleted: states.teamCompleted,
    dailyPluginEnabled: states.dailyPluginEnabled,
    dailyAutoEnabled: states.dailyAutoEnabled,
    dailyEnabled: states.dailyEnabled,
    dailyPending: states.dailyPending,
    monthSummary: states.monthSummary,
    currentMonth: states.currentMonth,
    verdict: verdict,
  };
}
