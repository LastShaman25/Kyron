"use client";

import { useCallback, useEffect, useState } from "react";

import { getCourseReview } from "@/features/qa/api";
import { messageFromError } from "@/features/qa/labels";
import type { KyronCourseReview } from "@/types/api";

export type CourseReviewState =
  | { status: "loading" }
  | { status: "ready"; review: KyronCourseReview | null; changedAfterApproval: boolean }
  | { status: "error"; message: string };

const NO_REVIEW: CourseReviewState = { status: "ready", review: null, changedAfterApproval: false };

// The course content of a run's approval snapshot. It is large, so it is
// fetched once per run and approval snapshot (and on "Try again"), never with
// each poll of the run.
export function useCourseReview(runId: string, snapshotId: string | null) {
  const [attempt, setAttempt] = useState(0);
  const key = `${runId}:${snapshotId ?? ""}:${attempt}`;
  const [loaded, setLoaded] = useState<{ key: string; state: CourseReviewState } | null>(null);

  useEffect(() => {
    if (!snapshotId) {
      return;
    }

    const controller = new AbortController();

    getCourseReview(runId, controller.signal)
      .then((response) => {
        if (!controller.signal.aborted) {
          setLoaded({
            key,
            state: { status: "ready", review: response.review, changedAfterApproval: response.changedAfterApproval },
          });
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setLoaded({ key, state: { status: "error", message: messageFromError(error, "The course could not be loaded.") } });
        }
      });

    return () => controller.abort();
  }, [key, runId, snapshotId]);

  const retry = useCallback(() => setAttempt((current) => current + 1), []);
  // An approval without a snapshot has no course copy to fetch.
  const state: CourseReviewState = !snapshotId
    ? NO_REVIEW
    : loaded?.key === key
      ? loaded.state
      : { status: "loading" };

  return { state, retry };
}
