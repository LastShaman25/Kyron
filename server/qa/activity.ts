import type { StoredQaRun } from "./types";

// When the current step started and when the run last got busy, so pages can
// show live "for 3m 12s" clocks. Every write of a run goes through saveRun or
// updateRun, which call this with the stored run and the run about to be
// written. Runs saved before these fields existed fall back to updatedAt.
export function stampActivity(previous: StoredQaRun | null, next: StoredQaRun, now: string): StoredQaRun {
  const stageChanged =
    previous === null || previous.stage !== next.stage || previous.stageMessage !== next.stageMessage;
  const busy = next.pendingSteps.length > 0;
  const wasBusy = previous !== null && previous.pendingSteps.length > 0;

  return {
    ...next,
    // A render check keeps the same message, so the render's clock keeps
    // running from when it began. A new busy spell always starts a new step.
    stageSince: stageChanged || (busy && !wasBusy) ? now : (previous.stageSince ?? previous.updatedAt),
    busySince: !busy ? null : wasBusy ? (previous.busySince ?? previous.updatedAt) : now,
  };
}
