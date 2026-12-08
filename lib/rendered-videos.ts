import type { KyronCourseReview, QaRun } from "@/types/api";

// The rendered videos of an approved course, shared by the course page and
// the routes that list and play them, so both agree on when they are shown.

// The video parts a learner hears, in playback order. Kyron's wait videos are
// silent and never rendered, so they are not shown.
export const NARRATED_VIDEO_PARTS = ["lecture_video", "question_video", "activity_question_video"] as const;

export type NarratedVideoPart = (typeof NARRATED_VIDEO_PARTS)[number];

export function isNarratedVideoPart(value: string | null): value is NarratedVideoPart {
  return value !== null && (NARRATED_VIDEO_PARTS as readonly string[]).includes(value);
}

// The course's narrated videos, in course order: each activity's video parts
// that have a narrated scene, from the course copy the person approved.
export function narratedVideoParts(
  review: Pick<KyronCourseReview, "activities">,
): Array<{ activityId: string; part: NarratedVideoPart }> {
  return review.activities.flatMap((activity) =>
    NARRATED_VIDEO_PARTS.filter((part) =>
      activity.scenes.some((scene) => scene.part === part && Boolean(scene.narration?.trim())),
    ).map((part) => ({ activityId: activity.id, part })),
  );
}

// A render that is over, whose videos are shown: done (every video rendered),
// failed (some did not; the rest are shown) or unfinished (it did not finish
// in time, or its status could not be read: what Kyron has is shown).
export type FinishedRender = {
  status: "done" | "failed" | "unfinished";
  // Which render of the run: 1 the first, 2 the re-render.
  render: number;
  failedActivityIds: string[];
  // The course copy the render was requested from; null when not recorded.
  snapshotId: string | null;
};

type RenderRun = Pick<
  QaRun,
  "source" | "target" | "renderApproval" | "renderOutcome" | "media" | "videoRequests" | "currentStep"
>;

// The render whose videos an approved Kyron course shows; null before one
// finished, while a re-render is on its way (the videos are about to change,
// and carry the old narration), and when the request failed.
export function finishedRender(run: RenderRun): FinishedRender | null {
  if (run.source !== "kyron_mcp" || run.target !== "lesson" || run.renderApproval?.status !== "approved") {
    return null;
  }

  if (run.currentStep === "video_request" || run.currentStep === "video_poll") {
    return null;
  }

  const outcome = run.renderOutcome ?? null;

  if (outcome) {
    return outcome.status === "not_sent"
      ? null
      : {
          status: outcome.status,
          render: outcome.render,
          failedActivityIds: outcome.failedActivityIds,
          snapshotId: outcome.snapshotId ?? null,
        };
  }

  // Runs from before the outcome was recorded (Dec 2026): QA checks a
  // render's narration only once the render is done, and a new render clears
  // the check, so a narration check that did not fail means a finished render.
  const renders = run.videoRequests ?? 0;

  return renders > 0 && run.media?.source === "kyron_mcp" && run.media.status !== "failed"
    ? { status: "done", render: renders, failedActivityIds: [], snapshotId: null }
    : null;
}
