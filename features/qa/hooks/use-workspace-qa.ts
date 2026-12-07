"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { advanceDelayMs } from "@/features/qa/advance-delay";
import { advanceQaRun, getWorkspaceQa } from "@/features/qa/api";
import { messageFromError } from "@/features/qa/labels";
import { shouldRefreshOnReturn, wakeableWait } from "@/features/shared/live/page-visible";
import { useOnPageVisible } from "@/features/shared/live/use-live";
import type { QaRunDetailResponse, QaWorkspaceQaResponse } from "@/types/api";

const RETRY_DELAY_MS = 8_000;

export type WorkspaceQaState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; qa: QaWorkspaceQaResponse; advanceError: string | null };

// When each run's next due step (a render check) may run, in this browser's time.
export type WorkspaceQaNextChecks = {
  setup: number | null;
  lesson: number | null;
};

const NO_CHECKS: WorkspaceQaNextChecks = { setup: null, lesson: null };

// Loads a workspace's setup and lesson checks and keeps advancing whichever is
// still running while the workspace page is open. The loop keeps going in a
// hidden tab (on localhost the open page is what moves QA on); coming back
// only cuts the current wait short, or reloads once if the loop had stopped.
export function useWorkspaceQa(
  workspaceId: string,
  { onSetupSettled, refreshKey }: { onSetupSettled: () => void; refreshKey: number },
) {
  const [state, setState] = useState<WorkspaceQaState>({ status: "loading" });
  const [cycle, setCycle] = useState(0);
  const [nextCheckAt, setNextCheckAt] = useState<WorkspaceQaNextChecks>(NO_CHECKS);
  const onSetupSettledRef = useRef(onSetupSettled);
  const stateRef = useRef(state);
  // The running load and advance loop, if any; a return never starts a second.
  const loopRef = useRef<object | null>(null);
  const lastLoadAtRef = useRef<number | null>(null);

  useEffect(() => {
    onSetupSettledRef.current = onSetupSettled;
  }, [onSetupSettled]);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const loop = {};

    loopRef.current = loop;

    async function advanceActiveRuns(initial: QaWorkspaceQaResponse) {
      let qa = initial;

      for (let active = nextActiveRun(qa); active && !signal.aborted; active = nextActiveRun(qa)) {
        try {
          const detail = await advanceQaRun(active.run.id, signal);
          const setup = active.run.target === "course_setup";
          const setupSettled = setup && detail.pendingStepCount === 0;
          const receivedAt = Date.now();

          qa = setup ? { ...qa, setup: detail } : { ...qa, lesson: detail };
          lastLoadAtRef.current = receivedAt;
          setNextCheckAt((current) => ({ ...current, [setup ? "setup" : "lesson"]: nextCheckFrom(detail, receivedAt) }));
          setState({ status: "ready", qa, advanceError: null });

          if (setupSettled) {
            onSetupSettledRef.current();
          }

          await wakeableWait(advanceDelayMs(detail), signal);
        } catch (error) {
          if (signal.aborted) {
            return;
          }

          setState({ status: "ready", qa, advanceError: messageFromError(error, "The quality check could not advance.") });
          await wakeableWait(RETRY_DELAY_MS, signal);
        }
      }
    }

    async function load() {
      try {
        const qa = await getWorkspaceQa(workspaceId, signal);
        const receivedAt = Date.now();

        lastLoadAtRef.current = receivedAt;
        setNextCheckAt(nextChecksFrom(qa, receivedAt));
        setState({ status: "ready", qa, advanceError: null });
        await advanceActiveRuns(qa);
      } catch (error) {
        if (signal.aborted) {
          return;
        }

        const message = messageFromError(error, "Quality checks could not be loaded.");
        const reloading = stateRef.current.status === "ready";

        // A failed reload keeps what is shown (and anything typed into it) and
        // tries again; only a failed first load replaces the panel with the error.
        setState((current) =>
          current.status === "ready" ? { ...current, advanceError: message } : { status: "error", message },
        );

        if (reloading) {
          await wakeableWait(RETRY_DELAY_MS, signal);

          if (!signal.aborted) {
            setCycle((current) => current + 1);
          }
        }
      } finally {
        if (loopRef.current === loop) {
          loopRef.current = null;
        }
      }
    }

    void load();

    return () => controller.abort();
  }, [workspaceId, cycle, refreshKey]);

  // Back on a tab whose loop had stopped (awaiting approval, finished, or the
  // first load failed): reload once, which advances again if work appeared.
  useOnPageVisible(() => {
    const now = Date.now();

    if (loopRef.current !== null || !shouldRefreshOnReturn(lastLoadAtRef.current, now)) {
      return;
    }

    lastLoadAtRef.current = now;
    setCycle((current) => current + 1);
  });

  const applyQa = useCallback((qa: QaWorkspaceQaResponse) => {
    const receivedAt = Date.now();
    const shown = stateRef.current.status === "ready" ? stateRef.current.qa : null;

    // A caller may pass back a run it did not just receive (the setup next to
    // a fresh lesson): that one keeps its countdown.
    setNextCheckAt((current) => ({
      setup: shown && qa.setup === shown.setup ? current.setup : nextCheckFrom(qa.setup, receivedAt),
      lesson: shown && qa.lesson === shown.lesson ? current.lesson : nextCheckFrom(qa.lesson, receivedAt),
    }));
    setState({ status: "ready", qa, advanceError: null });
    setCycle((current) => current + 1);
  }, []);

  return { state, applyQa, nextCheckAt };
}

function nextActiveRun(qa: QaWorkspaceQaResponse): QaRunDetailResponse | null {
  if (qa.setup && qa.setup.pendingStepCount > 0) {
    return qa.setup;
  }

  return qa.lesson && qa.lesson.pendingStepCount > 0 ? qa.lesson : null;
}

// nextStepInMs counts from when the server answered, which is (near enough)
// when the answer arrived here.
function nextCheckFrom(detail: QaRunDetailResponse | null, receivedAt: number): number | null {
  return detail?.nextStepInMs != null ? receivedAt + detail.nextStepInMs : null;
}

function nextChecksFrom(qa: QaWorkspaceQaResponse, receivedAt: number): WorkspaceQaNextChecks {
  return { setup: nextCheckFrom(qa.setup, receivedAt), lesson: nextCheckFrom(qa.lesson, receivedAt) };
}
