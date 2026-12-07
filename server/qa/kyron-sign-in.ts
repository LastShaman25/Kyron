import "server-only";

import { KYRON_NOT_CONNECTED_MESSAGE } from "@/server/kyron-mcp/errors";
import type { QaStopCause } from "@/types/api";

import { isKyronLessonRun } from "./run-records";
import type { StoredQaRun } from "./types";

// How a Kyron check that stopped for the Kyron sign-in is worded, and which
// of those stops connecting Kyron starts again. Only the cause is saved:
// what happens next depends on later events, so the pages add it
// (kyronRestart).

export const KYRON_NOT_CONNECTED_STOP = "QA stopped: Kyron is not connected.";
export const KYRON_SIGN_IN_BROKEN_STOP = "QA stopped: the Kyron sign-in no longer works.";
// For a stop that does not start again by itself (an approved check), the
// fix is the admin's; Run QA again follows.
export const ADMIN_CONNECTS_KYRON = "The admin connects Kyron on the Kyron page.";

// Why a stopped run stopped, when connecting Kyron starts it again. A Kyron
// check stopped before the cause was recorded is told by its message, as
// long as nobody had approved it (an approved one stopped the same way).
export function stopCauseOf(run: StoredQaRun): QaStopCause | null {
  if (run.stage !== "blocked" || run.pendingSteps.length > 0) {
    return null;
  }

  if (run.stopCause) {
    return run.stopCause;
  }

  return legacyNotConnectedStop(run) && !run.renderApproval && run.videoJobId === null ? "kyron_sign_in" : null;
}

// The stop message as people read it. A check stopped before the cause was
// recorded says "Use Connect Kyron first", which only the admin can do: it
// reads as a new one instead.
export function publicStageMessage(run: StoredQaRun): string {
  if (!legacyNotConnectedStop(run)) {
    return run.stageMessage;
  }

  return stopCauseOf(run) ? KYRON_NOT_CONNECTED_STOP : `${KYRON_NOT_CONNECTED_STOP} ${ADMIN_CONNECTS_KYRON}`;
}

function legacyNotConnectedStop(run: StoredQaRun): boolean {
  return (
    run.stage === "blocked" &&
    !run.stopCause &&
    isKyronLessonRun(run) &&
    run.stageMessage === KYRON_NOT_CONNECTED_MESSAGE
  );
}
