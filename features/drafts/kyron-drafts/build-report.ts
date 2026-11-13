import type { KyronBuildCheck } from "@/types/api";

const PART_LABELS: Record<string, string> = {
  lecture_video: "lecture video",
  question_video: "question video",
  wait_video: "waiting video",
  activity_question_video: "question video",
  activity_wait_video: "waiting video",
  analysis_wait_video: "feedback video",
};
const AVATAR_FAILURE = /Could not generate avatar video for scene \d+/gi;

// Kyron lists every failed avatar video in one long message; this says how
// many failed and keeps anything else Kyron said.
export function summarizeStatusMessage(message: string): string {
  const failures = message.match(AVATAR_FAILURE) ?? [];

  if (failures.length < 2) {
    return message;
  }

  const rest = message.replace(AVATAR_FAILURE, "").replace(/\s+/g, " ").trim();

  return [`Kyron could not generate ${failures.length} avatar videos.`, rest].filter(Boolean).join(" ");
}

// The activity in Kyron Studio, next to the draft's editor address
// (…/studio/learning-assets/{draft}/overview).
export function studioActivityUrl(editorUrl: string, sectionId: number | null, activityId: number): string {
  try {
    const url = new URL(editorUrl);
    const base = url.pathname.replace(/\/overview\/?$/, "").replace(/\/+$/, "");

    url.pathname = sectionId === null ? base : `${base}/sections/${sectionId}/activities/${activityId}`;
    url.search = "";
    url.hash = "";

    return url.toString();
  } catch {
    return editorUrl;
  }
}

// Kyron generated the whole template and only its own video render failed:
// the template goes on to QA and the person's review (mirrors the server's
// readyForReview).
export function videoOnlyFailure(check: KyronBuildCheck | null): boolean {
  return Boolean(
    check &&
      check.collectionStatus === "done" &&
      check.activityCount > 0 &&
      check.failed.length > 0 &&
      check.failed.every((failed) => failed.failedScenes === 0),
  );
}

// What failed in one activity, in words.
export function describeFailure(failed: KyronBuildCheck["failed"][number]): string {
  const parts = [...new Set(failed.parts.map((part) => PART_LABELS[part] ?? part.replace(/_/g, " ")))];
  const scenes = failed.failedScenes > 0 ? `${failed.failedScenes} scene${failed.failedScenes === 1 ? "" : "s"}` : null;

  if (parts.length === 0 && !scenes) {
    return "shows an error";
  }

  return [parts.length > 0 ? `${parts.join(" and ")} failed` : null, scenes ? `${scenes} not generated` : null]
    .filter(Boolean)
    .join("; ");
}
