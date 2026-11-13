import type { DraftGeneration, DraftStatus, KyronBuildCheck } from "@/types/api";

// Kyron documents 5-15 minutes for a build. Past this, a build still running
// is looked at (read-only), and again every BUILD_RECHECK_MINUTES.
export const BUILD_CHECK_AFTER_MINUTES = 15;
export const BUILD_RECHECK_MINUTES = 5;
// Only recent drafts are looked at.
export const BUILD_CHECK_WITHIN_DAYS = 14;
// A build counts as stuck once it runs past its limit and Kyron's status has
// not moved for this long.
const NO_PROGRESS_MINUTES = 15;
const LONG_LESSON_SECONDS = 1800;

export function stallLimitMinutes(durationSeconds: number | null): number {
  return durationSeconds !== null && durationSeconds >= LONG_LESSON_SECONDS ? 90 : 45;
}

// How a build is going, for a draft Kyron is still building or that failed;
// undefined otherwise.
export function draftGeneration(
  {
    check,
    createdAt,
    durationSeconds,
    status,
    statusMessageChangedAt,
  }: {
    check: KyronBuildCheck | null;
    createdAt: string;
    durationSeconds: number | null;
    status: DraftStatus;
    statusMessageChangedAt: string | null;
  },
  now: Date,
): DraftGeneration | undefined {
  if (status !== "started" && status !== "error") {
    return undefined;
  }

  const limit = stallLimitMinutes(durationSeconds);
  const minutesSince = (iso: string) => Math.max(0, Math.floor((now.getTime() - Date.parse(iso)) / 60_000));
  const minutesSinceProgress = minutesSince(statusMessageChangedAt ?? createdAt);

  return {
    stalled: status === "started" && minutesSince(createdAt) >= limit && minutesSinceProgress >= NO_PROGRESS_MINUTES,
    stallLimitMinutes: limit,
    minutesSinceProgress,
    check,
  };
}

// A stored check, validated: it comes back from the database as plain JSON.
export function parseBuildCheck(value: unknown): KyronBuildCheck | null {
  const record = asRecord(value);

  if (
    !record ||
    typeof record.checkedAt !== "string" ||
    typeof record.collectionStatus !== "string" ||
    typeof record.lessonId !== "number" ||
    typeof record.activityCount !== "number" ||
    !Array.isArray(record.failed)
  ) {
    return null;
  }

  return {
    checkedAt: record.checkedAt,
    collectionStatus: record.collectionStatus,
    lessonId: record.lessonId,
    activityCount: record.activityCount,
    failed: record.failed.flatMap((item) => {
      const failed = asRecord(item);

      return failed && typeof failed.activityId === "number" && typeof failed.name === "string"
        ? [{
            activityId: failed.activityId,
            sectionId: typeof failed.sectionId === "number" ? failed.sectionId : null,
            name: failed.name,
            parts: Array.isArray(failed.parts) ? failed.parts.filter((part): part is string => typeof part === "string") : [],
            failedScenes: typeof failed.failedScenes === "number" ? failed.failedScenes : 0,
          }]
        : [];
    }),
  };
}

// Kyron generated the whole template and only its own video render failed (or
// its REST status is stuck): the content can go on to QA and the person's
// review. Missing scenes mean the template itself is incomplete.
export function readyForReview(check: KyronBuildCheck): boolean {
  return (
    check.collectionStatus === "done" &&
    check.activityCount > 0 &&
    check.failed.every((failed) => failed.failedScenes === 0)
  );
}

// Whether a new check names other failed activities than the last one.
export function failuresChanged(previous: KyronBuildCheck | null, next: KyronBuildCheck): boolean {
  const ids = (check: KyronBuildCheck | null) =>
    (check?.failed ?? []).map((failed) => failed.activityId).sort((left, right) => left - right).join(",");

  return ids(previous) !== ids(next);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}
