import "server-only";

import { keepGeneratedStatus } from "@/server/drafts/kyron-drafts/generated-status";
import {
  BUILD_CHECK_AFTER_MINUTES,
  BUILD_CHECK_WITHIN_DAYS,
  BUILD_RECHECK_MINUTES,
  draftGeneration,
  failuresChanged,
  parseBuildCheck,
  readyForReview,
} from "@/server/drafts/kyron-drafts/generation";
import {
  claimNextBuildCheck,
  getDraftGenerationRecord,
  listDraftsByIds,
  listDraftsByUser,
  listDraftsForSynchronization,
  listGeneratingDrafts,
  markDraftAvailabilityUnknown,
  markDraftUnavailable,
  saveBuildCheck,
  saveDraft,
} from "@/server/drafts/kyron-drafts/repository";
import type { StoredDraft } from "@/server/drafts/kyron-drafts/types";
import type {
  PageRequest,
  PageResult,
} from "@/server/http/pagination";
import {
  findWorkspaceOwnerByKyronDraftId,
  getDraftWorkspaceById,
} from "@/server/drafts/workspaces/repository";
import { type CurrentUser, getCurrentUser } from "@/server/identity/current-user";
import {
  createKyronLessonCollection,
  getKyronLessonCollection,
  KyronClientError,
} from "@/server/kyron/client";
import { toDraft } from "@/server/kyron/normalize";
import { readKyronConnection } from "@/server/kyron-mcp/token-store";
import { logEvent } from "@/server/logging/writer";
import { readKyronBuildProblems } from "@/server/qa/kyron-lesson";
import { draftTemplateChecked, queueQaForCompletedDraft } from "@/server/qa/service";
import type {
  CreateDraftRequest,
  Draft,
} from "@/types/api";

const DRAFT_SYNC_CONCURRENCY = 4;
const POLLER_BATCH_SIZE = 10;
// Each generating draft is checked at most this often.
const POLLER_MIN_INTERVAL_SECONDS = 30;

export async function createDraftWithRequiredPersistence(
  input: CreateDraftRequest,
): Promise<Draft> {
  const draft = await requestDraftCreation(input);

  await saveDraft(draft, await getCurrentUser(), input.assetType);

  return draft;
}

export class DraftNotFoundError extends Error {
  constructor(message = "This draft was not found.") {
    super(message);
    this.name = "DraftNotFoundError";
  }
}

// A draft's status for the person it belongs to: their saved draft, or the
// draft of one of their workspaces. Anyone else's (or an id the app does not
// know) is not found, and Kyron is not asked, so nobody can pull another
// person's draft into their own list or start its QA check.
export async function syncCurrentUserDraft(id: number): Promise<Draft> {
  const user = await getCurrentUser();
  const [saved] = await listDraftsByIds(user.id, [id]);
  const owned = saved !== undefined || (await findWorkspaceOwnerByKyronDraftId(id))?.ownerId === user.id;

  if (!owned) {
    throw new DraftNotFoundError();
  }

  return syncDraft(id, user);
}

async function syncDraft(id: number, user: CurrentUser): Promise<Draft> {
  try {
    const reported = toDraft(await getKyronLessonCollection(id));
    const draft = await withGeneratedStatus(reported);

    await persistDraft(draft, user);

    if (reported.status === "done") {
      await notifyQaOfCompletedDraft(draft);
    }

    return withGeneration(draft);
  } catch (error) {
    if (error instanceof KyronClientError) {
      if (error.code === "KYRON_NOT_FOUND") {
        await persistAvailability(id, "unavailable", user);
      } else if (
        error.retryable ||
        error.code === "KYRON_INVALID_RESPONSE"
      ) {
        await persistAvailability(id, "unknown", user);
      }
    }

    throw error;
  }
}

// Server-side status poller, run by the worker: checks drafts that are still
// generating for every owner, so a finished draft starts its lesson check
// without anyone keeping a page open.
export async function syncGeneratingDraftsForAllOwners(limit = POLLER_BATCH_SIZE): Promise<number> {
  const drafts = await listGeneratingDrafts(limit, POLLER_MIN_INTERVAL_SECONDS);
  let synced = 0;

  for (const stored of drafts) {
    try {
      const reported = toDraft(await getKyronLessonCollection(stored.id));
      const draft = await withGeneratedStatus(reported);

      await saveDraft(draft, { ...stored.createdBy, role: "user" });

      if (reported.status === "done") {
        await notifyQaOfCompletedDraft(draft);
      }

      synced += 1;
    } catch (error) {
      console.error("Server-side draft status check failed.", {
        draftId: stored.id,
        message: error instanceof Error ? error.message : "Unknown error",
      });
    }
  }

  await checkNextKyronBuild();

  return synced;
}

// One read-only look per worker tick at a build that runs long or failed
// (Kyron rate-limits reads), recording the activities that show an error.
// Nothing is sent to Kyron. A worker without its own Kyron connection claims
// nothing, so it does not take turns from one that has a connection (local
// development and the live site share the database but not the sign-in).
export async function checkNextKyronBuild(): Promise<boolean> {
  let claimed: Awaited<ReturnType<typeof claimNextBuildCheck>> = null;

  try {
    if (!(await readKyronConnection())) {
      return false;
    }

    claimed = await claimNextBuildCheck({
      afterMinutes: BUILD_CHECK_AFTER_MINUTES,
      recheckMinutes: BUILD_RECHECK_MINUTES,
      withinDays: BUILD_CHECK_WITHIN_DAYS,
    });

    if (!claimed) {
      return false;
    }

    const check = await readKyronBuildProblems(claimed.id);

    await saveBuildCheck(claimed.id, check);

    // Kyron built the template and only its videos failed: QA checks the
    // content and the person reviews it; the approved render redoes the videos.
    // Only once Kyron's status settled on "error": while it still says
    // "started", Kyron may be rendering, and a person can go on with the
    // "Review the template" button if it is stuck.
    if (claimed.status === "error" && readyForReview(check)) {
      await notifyQaOfCompletedDraft({ id: claimed.id });
    }

    if (check.failed.length > 0 && failuresChanged(parseBuildCheck(claimed.previous), check)) {
      await logEvent({
        category: "draft",
        event: "draft.kyron_problems",
        level: "warn",
        message: `Kyron shows errors in ${check.failed.length} of ${check.activityCount} activities of draft ${claimed.id}: ${check.failed
          .slice(0, 5)
          .map((failed) => `"${failed.name}"`)
          .join(", ")}${check.failed.length > 5 ? " and more" : ""}.`,
        kyronDraftId: claimed.id,
      });
    }
  } catch (error) {
    console.warn("Kyron build check skipped.", {
      draftId: claimed?.id ?? null,
      message: error instanceof Error ? error.message : "Unknown error",
    });
  }

  return claimed !== null;
}

export class BuildNotReviewableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BuildNotReviewableError";
  }
}

// "Review the template": the person asks to go on with a build whose REST
// status failed or is stuck. A fresh read-only check confirms Kyron generated
// the whole template; then QA checks it and the review follows. Nothing is
// rendered here; the approved render is the last step.
export async function reviewKyronBuildForCurrentUser(workspaceId: string): Promise<Draft> {
  const user = await getCurrentUser();
  const workspace = await getDraftWorkspaceById(workspaceId, user.id);

  if (!workspace?.kyronDraftId) {
    throw new BuildNotReviewableError("This draft has not been sent to Kyron yet.");
  }

  const check = await readKyronBuildProblems(workspace.kyronDraftId);

  await saveBuildCheck(workspace.kyronDraftId, check);

  if (!readyForReview(check)) {
    throw new BuildNotReviewableError(
      check.collectionStatus !== "done"
        ? "Kyron is still building this draft. Try again when it finishes."
        : "Kyron did not generate every scene, so the course is incomplete. Open the failed activities in Kyron Studio.",
    );
  }

  await queueQaForCompletedDraft({ id: workspace.kyronDraftId });

  return syncDraft(workspace.kyronDraftId, user);
}

// Adds how the build is going to a draft Kyron is still building or that
// failed. A database problem leaves the status response as it was.
async function withGeneration(draft: Draft): Promise<Draft> {
  if (draft.status === "done") {
    return draft;
  }

  try {
    const record = await getDraftGenerationRecord(draft.id);
    const generation = record
      ? draftGeneration(
          {
            check: parseBuildCheck(record.problems),
            createdAt: record.createdAt,
            durationSeconds: record.durationSeconds,
            status: draft.status,
            statusMessageChangedAt: record.statusMessageChangedAt,
          },
          new Date(),
        )
      : undefined;

    return generation ? { ...draft, generation } : draft;
  } catch (error) {
    console.error("Could not read the draft's build checks.", {
      draftId: draft.id,
      message: error instanceof Error ? error.message : "Unknown error",
    });

    return draft;
  }
}

// A template QA already checked stays generated (see keepGeneratedStatus).
// If that cannot be looked up, Kyron's own status is used.
async function withGeneratedStatus(draft: Draft): Promise<Draft> {
  if (draft.status === "done") {
    return draft;
  }

  try {
    return keepGeneratedStatus(draft, await draftTemplateChecked(draft.id));
  } catch (error) {
    console.error("Could not check whether QA already read the draft.", {
      draftId: draft.id,
      message: error instanceof Error ? error.message : "Unknown error",
    });

    return draft;
  }
}

export async function listCurrentUserDrafts(
  page: PageRequest,
): Promise<PageResult<StoredDraft>> {
  const user = await getCurrentUser();

  return listDraftsByUser(user.id, page);
}

export async function listCurrentUserDraftsByIds(
  draftIds: number[],
): Promise<StoredDraft[]> {
  const user = await getCurrentUser();

  return listDraftsByIds(user.id, draftIds);
}

export async function syncCurrentUserDrafts(
  page: PageRequest,
): Promise<PageResult<StoredDraft>> {
  const user = await getCurrentUser();
  const drafts = await listDraftsForSynchronization(user.id, false);

  await syncDraftRecords(drafts, user);

  return listDraftsByUser(user.id, page);
}

export async function syncCurrentUserGeneratingDrafts(
  page: PageRequest,
): Promise<PageResult<StoredDraft>> {
  const user = await getCurrentUser();
  const drafts = await listDraftsForSynchronization(user.id, true);

  await syncDraftRecords(drafts, user);

  return listDraftsByUser(user.id, page);
}

async function syncDraftRecords(drafts: StoredDraft[], user: CurrentUser): Promise<void> {
  for (
    let index = 0;
    index < drafts.length;
    index += DRAFT_SYNC_CONCURRENCY
  ) {
    const batch = drafts.slice(index, index + DRAFT_SYNC_CONCURRENCY);
    const results = await Promise.allSettled(
      batch.map((draft) => syncDraft(draft.id, user)),
    );

    for (const result of results) {
      if (
        result.status === "rejected" &&
        result.reason instanceof KyronClientError &&
        result.reason.code === "KYRON_UNAUTHORIZED"
      ) {
        throw result.reason;
      }
    }
  }
}

async function requestDraftCreation(
  input: CreateDraftRequest,
): Promise<Draft> {
  const collection = await createKyronLessonCollection({
    name: input.name,
    description: input.description,
    learning_objective: input.learningObjective,
    audience: input.audience,
    duration: input.duration,
    lesson_type: input.assetType,
    ...(input.assetFolderId
      ? { asset_folder_id: input.assetFolderId }
      : {}),
    ...(input.alignmentContentSignedId
      ? {
          alignment_content_signed_id:
            input.alignmentContentSignedId,
        }
      : {}),
  });

  return toDraft(collection);
}

async function persistDraft(draft: Draft, user: CurrentUser): Promise<void> {
  try {
    await saveDraft(draft, user);
  } catch (error) {
    console.error("Draft persistence failed.", {
      draftId: draft.id,
      operation: "synchronization",
      message:
        error instanceof Error ? error.message : "Unknown database error",
    });
  }
}

async function notifyQaOfCompletedDraft(draft: { id: number }): Promise<void> {
  try {
    await queueQaForCompletedDraft(draft);
  } catch (error) {
    console.error("QA queueing for a completed draft failed.", {
      draftId: draft.id,
      message: error instanceof Error ? error.message : "Unknown QA error",
    });
  }
}

async function persistAvailability(
  draftId: number,
  availability: "unavailable" | "unknown",
  user: CurrentUser,
): Promise<void> {
  try {
    if (availability === "unavailable") {
      await markDraftUnavailable(draftId, user.id);
    } else {
      await markDraftAvailabilityUnknown(draftId, user.id);
    }
  } catch (error) {
    console.error("Draft availability persistence failed.", {
      draftId,
      availability,
      message:
        error instanceof Error ? error.message : "Unknown database error",
    });
  }
}
