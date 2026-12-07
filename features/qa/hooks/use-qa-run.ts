"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { advanceDelayMs } from "@/features/qa/advance-delay";
import { advanceQaRun, getQaRun } from "@/features/qa/api";
import { messageFromError } from "@/features/qa/labels";
import { shouldRefreshOnReturn, wakeableWait } from "@/features/shared/live/page-visible";
import { useOnPageVisible } from "@/features/shared/live/use-live";
import type { QaRunDetailResponse } from "@/types/api";

const RETRY_DELAY_MS = 8_000;

export type QaRunState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; detail: QaRunDetailResponse; advanceError: string | null };

// Loads the run, then keeps advancing it one step at a time while it has
// pending work and the page stays open. The loop keeps going in a hidden tab
// (on localhost the open page is what moves QA on); coming back only cuts the
// current wait short, or reloads once if the loop had stopped.
export function useQaRun(runId: string) {
  const [state, setState] = useState<QaRunState>({ status: "loading" });
  const [cycle, setCycle] = useState(0);
  // When the next due step (a render check) may run, in this browser's time.
  const [nextCheckAt, setNextCheckAt] = useState<number | null>(null);
  const stateRef = useRef(state);
  // The running load and advance loop, if any; a return never starts a second.
  const loopRef = useRef<object | null>(null);
  const lastLoadAtRef = useRef<number | null>(null);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const loop = {};

    loopRef.current = loop;

    function show(detail: QaRunDetailResponse) {
      const receivedAt = Date.now();

      lastLoadAtRef.current = receivedAt;
      setNextCheckAt(nextCheckFrom(detail, receivedAt));
      setState({ status: "ready", detail, advanceError: null });
    }

    async function advanceWhilePending(initial: QaRunDetailResponse) {
      let detail = initial;

      while (detail.pendingStepCount > 0 && !signal.aborted) {
        try {
          detail = await advanceQaRun(runId, signal);
          show(detail);
          await wakeableWait(advanceDelayMs(detail), signal);
        } catch (error) {
          if (signal.aborted) {
            return;
          }

          setState({
            status: "ready",
            detail,
            advanceError: messageFromError(error, "The run could not advance."),
          });
          await wakeableWait(RETRY_DELAY_MS, signal);
        }
      }
    }

    async function load() {
      try {
        const detail = await getQaRun(runId, signal);

        show(detail);
        await advanceWhilePending(detail);
      } catch (error) {
        if (signal.aborted) {
          return;
        }

        const message = messageFromError(error, "The run could not be loaded.");
        const reloading = stateRef.current.status === "ready";

        // A failed reload (for example right after the computer wakes up)
        // keeps the run on screen and tries again; only a failed first load
        // replaces the page with the error.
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
  }, [runId, cycle]);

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

  const applyDetail = useCallback((detail: QaRunDetailResponse) => {
    const receivedAt = Date.now();

    lastLoadAtRef.current = receivedAt;
    setNextCheckAt(nextCheckFrom(detail, receivedAt));
    setState({ status: "ready", detail, advanceError: null });

    if (detail.pendingStepCount > 0) {
      setCycle((current) => current + 1);
    }
  }, []);

  return { state, applyDetail, nextCheckAt };
}

// nextStepInMs counts from when the server answered, which is (near enough)
// when the answer arrived here.
function nextCheckFrom(detail: QaRunDetailResponse, receivedAt: number): number | null {
  return detail.nextStepInMs != null ? receivedAt + detail.nextStepInMs : null;
}
