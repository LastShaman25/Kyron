import "server-only";

import { randomUUID } from "node:crypto";

import {
  findWorkspaceOwnerByKyronDraftId,
  getDraftWorkspaceById,
} from "@/server/drafts/workspaces/repository";
import { finishedRender, type NarratedVideoPart, narratedVideoParts } from "@/lib/rendered-videos";
import { canReviewTeamWork } from "@/lib/roles";
import { paginationMeta, type PageRequest } from "@/server/http/pagination";
import type { CurrentUser } from "@/server/identity/current-user";
import {
  openRenderedVideo,
  readRenderedActivities,
  readRenderedCaptions,
  RenderedVideoMissingError,
  type VideoAnswer,
} from "@/server/kyron-content/rendered-videos";
import { readScenePicture, type ReviewPicture } from "@/server/kyron-content/scene-picture";
import { KYRON_NOT_CONNECTED_MESSAGE } from "@/server/kyron-mcp/errors";
import { savedKyronSignIn } from "@/server/kyron-mcp/service";
import { logEvent } from "@/server/logging/writer";
import { ensureProductionJob } from "@/server/production/service";
import { applyVideoFormatForLesson, describeFormatResult } from "@/server/video-formats/apply";
import { readFormatPage } from "@/server/video-formats/cards";
import { VIDEO_FORMATS } from "@/types/api";
import type {
  DraftWorkspace,
  KyronCourseReview,
  QaAuditRequest,
  QaContentVersionDetail,
  QaContentVersionListResponse,
  QaCourseReviewResponse,
  QaDomain,
  QaDomainMetrics,
  QaEscalation,
  QaFinding,
  QaFindingDecisionRequest,
  QaHumanCheckRequest,
  QaLesson,
  QaLessonSnapshot,
  QaMetricsResponse,
  QaPatchProposal,
  QaRenderedVideosResponse,
  QaRun,
  QaRunDetailResponse,
  QaRunSummary,
  QaKyronRestart,
  QaSeverity,
  QaVideoFormatResult,
  QaWorkspaceQaResponse,
} from "@/types/api";

import { resolveContentSource, videoOffReason } from "./content-sources";
import { recordDefect } from "./defects";
import { describeError } from "./errors";
import { publicStageMessage, stopCauseOf } from "./kyron-sign-in";
import { headStepStatus, processNextStep, renderBudgetProblem, startQaRun } from "./pipeline";
import {
  attachSnapshotReview,
  claimRun,
  findLessonByWorkspace,
  getContentVersion,
  getLatestWorkspaceRun,
  getLesson,
  getRun,
  getSnapshot,
  hasKyronLessonRun,
  listChecksStoppedForKyronSignIn,
  listContentVersions,
  listLessons,
  listRuns,
  markSnapshotReviewUnavailable,
  releaseRun,
  saveLesson,
  saveMediaFile,
  saveSnapshot,
  updateRun,
} from "./repository";
import { sameText } from "./repair";
import { getRubricPack, QA_DOMAINS } from "./rubrics";
import { mediaUploadAvailable } from "./media-upload";
import { appendEvent, computeOutcome, isKyronLessonRun, isUnresolvedBlocking, totalTokens } from "./run-records";
import { buildSnapshot, hashPacket, parseLessonPacket, reviewFingerprint } from "./snapshot";
import { MAX_TRANSCRIPTION_BYTES } from "./transcription";
import type { StoredQaRun } from "./types";
import { loadWorkspaceReferences } from "./workspace-references";

const MEDIA_EXTENSIONS = /\.(mp4|m4a|mp3|mpeg|mpga|wav|webm|ogg|flac)$/i;
const DEFAULT_DOMAIN: QaDomain = "cpe";
const BLOCKING_STAGES = new Set(["changes_proposed", "escalated", "blocked", "error"]);
// Format results that mean this check's template is in the course.
const FORMAT_IN_COURSE: ReadonlySet<QaVideoFormatResult["status"]> = new Set(["applied", "already_applied", "incomplete"]);
const RUN_VERSION_HISTORY = 20;
// How long a generation or submission request keeps driving QA itself before
// leaving the rest to the worker or an open page.
export const INLINE_QA_BUDGET_MS = 120_000;
// Past this, a submit request is refused before the Kyron draft is started,
// so creating it (and recording a failure) fits in the 300-second limit.
const SUBMIT_GATE_LIMIT_MS = 150_000;

export class QaValidationError extends Error {
  readonly errors: string[];

  constructor(errors: string[]) {
    super(errors[0] ?? "The request is invalid.");
    this.name = "QaValidationError";
    this.errors = errors;
  }
}

export class QaNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QaNotFoundError";
  }
}

export class QaConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QaConflictError";
  }
}

export class QaSubmissionGateError extends Error {
  readonly reason: "checking" | "blocked";

  constructor(reason: "checking" | "blocked", message: string) {
    super(message);
    this.name = "QaSubmissionGateError";
    this.reason = reason;
  }
}

// Runtime step 1: after a course setup is generated, check it against the
// workspace's sources and apply safe fixes before anyone submits it.
export async function runSetupQaAfterGeneration({
  budgetMs = INLINE_QA_BUDGET_MS,
  ownerId,
  startedBy,
  workspaceId,
}: {
  budgetMs?: number;
  ownerId: string;
  startedBy: string;
  workspaceId: string;
}): Promise<StoredQaRun | null> {
  const run = await startSetupQa({ ownerId, startedBy, workspaceId });

  return run ? driveUntilSettled(run.id, budgetMs) : null;
}

// Runtime step 2: Kyron creation waits for a current, passing setup check.
// Unresolved blocking findings need an explicit, recorded override.
// startedAt: when the submit request began. A check that used most of the
// request leaves too little time to create the Kyron draft, so the submit is
// refused before it starts (and before an override is logged); the next
// submit passes the settled check at once.
export async function assertSetupReadyForSubmission({
  override,
  startedAt = Date.now(),
  user,
  workspace,
}: {
  override: boolean;
  startedAt?: number;
  user: CurrentUser;
  workspace: DraftWorkspace;
}): Promise<void> {
  const lesson = await ensureWorkspaceLesson(workspace);
  const currentHash = hashPacket(await (await resolveContentSource("workspace_setup", lesson)).readLesson(lesson));
  let run = await getLatestWorkspaceRun(workspace.id, "course_setup");
  const checkedHash = run?.snapshotId ? (await getSnapshot(run.snapshotId))?.contentHash : null;

  if (!run || (run.pendingSteps.length === 0 && checkedHash !== currentHash)) {
    run = await startQaRun({
      createdBy: user.name,
      lesson,
      snapshot: null,
      source: "workspace_setup",
      target: "course_setup",
    });
  }

  const settled = await driveUntilSettled(run.id, INLINE_QA_BUDGET_MS);

  if (!settled || settled.pendingSteps.length > 0) {
    throw new QaSubmissionGateError(
      "checking",
      "Quality checks for the course setup are still running. Submit again in a moment.",
    );
  }

  if (!BLOCKING_STAGES.has(settled.stage)) {
    assertTimeLeftToSubmit(startedAt);
    return;
  }

  if (!override) {
    throw new QaSubmissionGateError(
      "blocked",
      `Quality check: ${settled.stageMessage} Review the findings below, or submit anyway.`,
    );
  }

  assertTimeLeftToSubmit(startedAt);
  await updateRun(settled.id, (current) =>
    appendEvent(current, "warn", `${user.name} submitted to Kyron with unresolved quality findings.`),
  );
  await logEvent({
    category: "qa",
    event: "qa.override",
    level: "warn",
    message: `${user.name} submitted "${workspace.name}" with unresolved setup findings (${settled.stage}).`,
    actorId: user.id,
    actorRole: user.role,
    qaRunId: settled.id,
    workspaceId: workspace.id,
  });
}

// Whether QA already checked this draft's generated template from Kyron.
export async function draftTemplateChecked(draftId: number): Promise<boolean> {
  const owner = await findWorkspaceOwnerByKyronDraftId(draftId);

  return owner ? hasKyronLessonRun(owner.workspaceId) : false;
}

// Runtime step 3: when Kyron finishes generating, check the generated lesson.
export async function queueQaForCompletedDraft(draft: { id: number }): Promise<void> {
  const owner = await findWorkspaceOwnerByKyronDraftId(draft.id);

  if (!owner) {
    return;
  }

  const workspace = await getDraftWorkspaceById(owner.workspaceId, owner.ownerId);

  if (!workspace) {
    return;
  }

  await ensureProductionJob({ ownerId: owner.ownerId, title: workspace.name, workspaceId: workspace.id });

  // Only a check that read the template from Kyron counts; a pasted (manual)
  // lesson check does not stand in for it.
  if (await hasKyronLessonRun(workspace.id)) {
    return;
  }

  const lesson = await ensureWorkspaceLesson(workspace);
  const run = await startKyronLessonRun(lesson, "Course launcher");

  // Reading the lesson is quick; it reports right away if Kyron MCP is not ready.
  await processNextStep(run.id);
}

// A check of the template Kyron generated. The draft's video format is
// applied first, so QA and the person review the template as it will look.
// The run is created first, so a second caller finds it and starts no second
// run; its lease keeps the QA driver from reading the template until the
// format is in it.
async function startKyronLessonRun(lesson: QaLesson, createdBy: string): Promise<StoredQaRun> {
  const run = await startQaRun({ createdBy, lesson, snapshot: null, source: "kyron_mcp", target: "lesson" });
  const claim = await claimRun(run.id);

  if (!claim) {
    return run;
  }

  const videoFormat = await applyVideoFormatForLesson(lesson);
  const released = await releaseRun(run.id, claim.leaseToken, (current) => {
    const next = { ...current, claimsWithoutRelease: 0 };

    if (!videoFormat) {
      return next;
    }

    const { level, message } = describeFormatResult(videoFormat);

    return appendEvent({ ...next, videoFormat }, level, message);
  });

  return released ?? run;
}

// Until Kyron MCP is mapped, the generated lesson content can be pasted on the
// workspace page. It is checked against the same workspace sources.
export async function importWorkspaceLessonContent({
  packet: value,
  user,
  workspaceId,
}: {
  packet: unknown;
  user: CurrentUser;
  workspaceId: string;
}): Promise<QaWorkspaceQaResponse> {
  const workspace = await requireOwnedWorkspace(workspaceId, user);

  if (!workspace.kyronDraftId) {
    throw new QaConflictError("Create the Kyron draft before checking its generated lesson.");
  }

  const parsed = parseLessonPacket(value);

  if (!parsed.ok) {
    throw new QaValidationError(parsed.errors);
  }

  const lesson = await ensureWorkspaceLesson(workspace);
  const references = await loadWorkspaceReferences({
    ownerId: workspace.createdBy.id,
    sourceText: workspace.sourceText,
    workspaceId: workspace.id,
  });
  const snapshot = await saveSnapshot(
    buildSnapshot({
      createdBy: user.name,
      lessonId: lesson.id,
      packet: { ...parsed.packet, references: [...references, ...parsed.packet.references] },
      source: "manual",
    }),
  );

  await startQaRun({ createdBy: user.name, lesson, snapshot, source: "manual", target: "lesson" });

  return getWorkspaceQa(workspaceId, user);
}

export async function startSetupQaForCurrentUser(
  workspaceId: string,
  user: CurrentUser,
): Promise<QaWorkspaceQaResponse> {
  const workspace = await requireOwnedWorkspace(workspaceId, user);

  if (workspace.kyronDraftId) {
    throw new QaConflictError("The course setup was already submitted to Kyron.");
  }

  await startSetupQa({ ownerId: workspace.createdBy.id, startedBy: user.name, workspaceId });

  return getWorkspaceQa(workspaceId, user);
}

// The draft page's Apply button: the owner accepts a course-setup suggestion,
// and the run writes it, verifies it and re-checks the setup.
export async function applySetupSuggestion(
  workspaceId: string,
  findingId: string,
  user: CurrentUser,
): Promise<QaWorkspaceQaResponse> {
  const workspace = await requireOwnedWorkspace(workspaceId, user);

  if (workspace.kyronDraftId) {
    throw new QaConflictError("The course setup was already submitted to Kyron.");
  }

  if (workspace.status !== "editing" && workspace.status !== "error") {
    throw new QaConflictError("The course setup can't be changed while the draft is being submitted.");
  }

  const run = await getLatestWorkspaceRun(workspaceId, "course_setup");
  const finding = run?.findings.find((candidate) => candidate.id === findingId);
  const lesson = run ? await getLesson(run.lessonId) : null;

  if (!run || !finding || !lesson) {
    throw new QaNotFoundError("This suggestion is not on the latest course setup check.");
  }

  const patch = requireApplicablePatch(run, finding);
  // Applying needs a verify and a re-check; without budget the run would stop.
  const overBudget = await renderBudgetProblem(run);

  if (overBudget) {
    throw new QaConflictError(`${overBudget} The suggestion was not applied.`);
  }

  const source = await resolveContentSource(run.source, lesson);
  const current = await source.readField(lesson, patch.activityId ?? "", patch.fieldPath);

  if (!sameText(current, patch.currentValue)) {
    throw new QaConflictError("This field changed since QA checked it. Use Check again for a fresh suggestion.");
  }

  await updateRunOrThrow(run.id, (fresh) => {
    const freshFinding = fresh.findings.find((candidate) => candidate.id === findingId);

    if (!freshFinding) {
      throw new QaNotFoundError("This suggestion is not on the latest course setup check.");
    }

    // Checked again inside the update, so a double click or a second tab
    // cannot queue the same change twice.
    requireApplicablePatch(fresh, freshFinding);

    return withFindingDecision(
      fresh,
      freshFinding,
      { outcome: "accepted", reason: "Applied from the draft page." },
      user,
      source.writable,
    );
  });

  return getWorkspaceQa(workspaceId, user);
}

function requireApplicablePatch(run: StoredQaRun, finding: QaFinding): QaPatchProposal {
  if (run.pendingSteps.length > 0) {
    throw new QaConflictError("Wait for the current check to finish, then apply the suggestion.");
  }

  if (finding.status !== "open" || !finding.proposedPatch) {
    throw new QaConflictError("This suggestion can no longer be applied. Use Check again for a fresh one.");
  }

  return finding.proposedPatch;
}

export async function getWorkspaceQa(
  workspaceId: string,
  user: CurrentUser,
): Promise<QaWorkspaceQaResponse> {
  await requireOwnedWorkspace(workspaceId, user);

  const [setupRun, lessonRun] = await Promise.all([
    getLatestWorkspaceRun(workspaceId, "course_setup"),
    getLatestWorkspaceRun(workspaceId, "lesson"),
  ]);

  return {
    setup: setupRun ? await toDetail(setupRun) : null,
    lesson: lessonRun ? await toDetail(lessonRun) : null,
  };
}

export async function listRunSummaries(user: CurrentUser): Promise<QaRunSummary[]> {
  const ownerId = isTeamReviewer(user) ? undefined : user.id;
  const [runs, lessons] = await Promise.all([listRuns({ ownerId }), listLessons(ownerId)]);

  return runs.map((run) => ({
    id: run.id,
    source: run.source,
    target: run.target,
    stage: run.stage,
    stageMessage: publicStageMessage(run),
    domain: run.domain,
    workspaceId: run.workspaceId,
    title: lessons.find((lesson) => lesson.id === run.lessonId)?.title ?? "Untitled draft",
    blockingFindings: run.findings.filter(isUnresolvedBlocking).length,
    totalFindings: run.findings.length,
    createdAt: run.createdAt,
    completedAt: run.completedAt,
    currentStep: run.pendingSteps[0]?.kind ?? null,
    stageSince: run.stageSince ?? run.updatedAt,
    media: run.media ? { source: run.media.source } : null,
  }));
}

export async function getRunDetail(runId: string, user: CurrentUser): Promise<QaRunDetailResponse> {
  return toDetail(await requireVisibleRun(runId, user));
}

// The course content of the snapshot the person approves, for "Check content
// & scenes". Served on its own, once per approval snapshot, so the polled run
// detail stays small. Null until QA asks for approval.
export async function getCourseReview(runId: string, user: CurrentUser): Promise<QaCourseReviewResponse> {
  const run = await requireVisibleRun(runId, user);
  const approval = run.renderApproval ?? null;
  const empty = { runId: run.id, snapshotId: null, checkedAt: null, review: null, changedAfterApproval: false };

  if (!approval?.snapshotId) {
    return empty;
  }

  const snapshot = await getSnapshot(approval.snapshotId);

  if (!snapshot) {
    return { ...empty, snapshotId: approval.snapshotId };
  }

  return {
    runId: run.id,
    snapshotId: snapshot.id,
    checkedAt: snapshot.createdAt,
    review: snapshot.review ?? (snapshot.reviewUnavailable ? null : await fillInReview(run, snapshot)),
    // QA's own later fixes leave the run on a newer snapshot than the approved one.
    changedAfterApproval: approval.status === "approved" && run.snapshotId !== null && run.snapshotId !== snapshot.id,
  };
}

// A check made before the review was kept: the course is read once, and the
// review is kept on the snapshot only if QA's content hash shows the course
// unchanged since that check. Otherwise there is nothing honest to show, and
// the snapshot notes it so Kyron is not read again; a failed read is retried.
async function fillInReview(run: StoredQaRun, snapshot: QaLessonSnapshot): Promise<KyronCourseReview | null> {
  // The hash can only still match while the run is on this check and nothing
  // was rendered (each scene's video is in QA's hash).
  const canMatch =
    isKyronLessonRun(run) && run.snapshotId === snapshot.id && run.media === null && run.videoJobId === null;

  if (!canMatch) {
    return null;
  }

  const lesson = await getLesson(run.lessonId);

  if (!lesson) {
    throw new QaNotFoundError("The QA record for this run was not found.");
  }

  const packet = await (await resolveContentSource(run.source, lesson)).readLesson(lesson, { forReview: true });

  if (!packet.review || hashPacket(packet) !== snapshot.contentHash) {
    await markSnapshotReviewUnavailable(snapshot.id);

    return null;
  }

  await attachSnapshotReview(snapshot.id, packet.review, reviewFingerprint(packet.review));

  return packet.review;
}

// A scene's picture for "Check content & scenes", so nobody has to open
// Kyron to see it. The app has one Kyron connection for everyone, so only a
// scene with a picture in this run's approval copy is read: the ids can
// never reach another activity in the Kyron organization.
export async function getScenePicture(
  runId: string,
  activityId: string,
  sceneId: string,
  user: CurrentUser,
): Promise<ReviewPicture> {
  const run = await requireVisibleRun(runId, user);
  const snapshotId = run.source === "kyron_mcp" && run.target === "lesson" ? run.renderApproval?.snapshotId : null;
  const review = snapshotId ? (await getSnapshot(snapshotId))?.review : null;
  const scene = review?.activities
    .find((activity) => activity.id === activityId)
    ?.scenes.find((candidate) => candidate.id === sceneId);
  const kyronActivityId = Number(activityId);

  if (!scene?.media.hasPicture || !Number.isSafeInteger(kyronActivityId) || kyronActivityId <= 0) {
    throw new QaNotFoundError("This scene has no picture in the course you are checking.");
  }

  const picture = await readScenePicture(kyronActivityId, sceneId);

  if (!picture) {
    throw new QaNotFoundError("Kyron no longer has a picture for this scene.");
  }

  return picture;
}

// The rendered videos of an approved course, once its render finished: each
// narrated video in course order, with Kyron's state now, its length and its
// caption languages. Read from Kyron (one read per activity, kept a minute);
// never a link.
export async function listRenderedVideos(runId: string, user: CurrentUser): Promise<QaRenderedVideosResponse> {
  const run = await requireVisibleRun(runId, user);
  const { notBefore, parts, render } = await renderedVideoParts(run);
  const activities = await readRenderedActivities(
    parts.map((item) => Number(item.activityId)),
    { notBefore },
  );

  return {
    runId: run.id,
    render,
    readAt: new Date().toISOString(),
    videos: parts.map(({ activityId, part }) => {
      const activity = activities.get(Number(activityId));
      const video = activity?.parts.get(part);

      return {
        activityId,
        part,
        status: video?.status ?? "missing",
        // Kyron gives one length per activity: its lecture video's.
        durationSeconds: part === "lecture_video" ? (activity?.durationSeconds ?? null) : null,
        captionLanguages: video ? [...video.captions.keys()] : [],
      };
    }),
  };
}

// Which rendered video a page asks for: the activity, the part, and the
// render its list came from.
export type RenderedVideoRequest = { activityId: string; part: NarratedVideoPart; render: number };

// A range of one rendered video, streamed from Kyron (see openRenderedVideo).
export async function getRenderedVideo(
  runId: string,
  video: RenderedVideoRequest,
  user: CurrentUser,
  { head = false, range, signal }: { head?: boolean; range: string | null; signal?: AbortSignal },
): Promise<VideoAnswer> {
  const { notBefore } = await requireRenderedPart(await requireVisibleRun(runId, user), video);

  return renderedMissingAsNotFound(() =>
    openRenderedVideo(Number(video.activityId), video.part, range, { head, notBefore, signal }),
  );
}

// One rendered video's captions in one language, as WebVTT text.
export async function getRenderedCaptions(
  runId: string,
  video: RenderedVideoRequest,
  language: string,
  user: CurrentUser,
  signal?: AbortSignal,
): Promise<string> {
  const { notBefore } = await requireRenderedPart(await requireVisibleRun(runId, user), video);

  return renderedMissingAsNotFound(() =>
    readRenderedCaptions(Number(video.activityId), video.part, language, { notBefore, signal }),
  );
}

async function renderedMissingAsNotFound<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    throw error instanceof RenderedVideoMissingError ? new QaNotFoundError(error.message) : error;
  }
}

// The approved course's narrated videos, once a render finished; the render
// they come from, and when it was recorded as over (Kyron reads from before
// then may hold an earlier render's links).
async function renderedVideoParts(run: StoredQaRun): Promise<{
  parts: Array<{ activityId: string; part: NarratedVideoPart }>;
  render: number;
  notBefore: number | null;
}> {
  const render = finishedRender(toPublicRun(run));
  const snapshotId = run.renderApproval?.snapshotId ?? null;

  if (!render || !snapshotId) {
    throw new QaNotFoundError("This course's videos have not finished rendering.");
  }

  const parts = (await approvedVideoParts(snapshotId)).filter((item) => isKyronActivityId(item.activityId));
  const recordedAt = run.renderOutcome?.at ? Date.parse(run.renderOutcome.at) : Number.NaN;

  return { parts, render: render.render, notBefore: Number.isFinite(recordedAt) ? recordedAt : null };
}

// A video is played only from a course whose render finished, only for one of
// its narrated videos, and only from the render the page listed: a page from
// before a re-render must not play the earlier videos as the new ones.
async function requireRenderedPart(run: StoredQaRun, video: RenderedVideoRequest): Promise<{ notBefore: number | null }> {
  const { notBefore, parts, render } = await renderedVideoParts(run);

  if (!parts.some((item) => item.activityId === video.activityId && item.part === video.part)) {
    throw new QaNotFoundError("This video is not part of the course you approved.");
  }

  if (video.render !== render) {
    throw new QaNotFoundError("These videos were rendered again since this page loaded. Reload the page to see the new ones.");
  }

  return { notBefore };
}

// The narrated videos of an approval's course copy. Each range of a playing
// video asks, so they are kept in memory for a while (the copy never changes).
const APPROVED_PARTS_TTL_MS = 10 * 60_000;
const MAX_APPROVED_PARTS = 100;
const approvedParts = new Map<string, { parts: Array<{ activityId: string; part: NarratedVideoPart }>; expiresAt: number }>();

async function approvedVideoParts(snapshotId: string): Promise<Array<{ activityId: string; part: NarratedVideoPart }>> {
  const kept = approvedParts.get(snapshotId);

  if (kept && kept.expiresAt > Date.now()) {
    return kept.parts;
  }

  const review = (await getSnapshot(snapshotId))?.review ?? null;

  if (!review) {
    throw new QaNotFoundError("This check has no copy of the course you approved, so its videos cannot be listed.");
  }

  const parts = narratedVideoParts(review);

  approvedParts.delete(snapshotId);

  while (approvedParts.size >= MAX_APPROVED_PARTS) {
    const oldest = approvedParts.keys().next();

    if (oldest.done) {
      break;
    }

    approvedParts.delete(oldest.value);
  }

  approvedParts.set(snapshotId, { parts, expiresAt: Date.now() + APPROVED_PARTS_TTL_MS });

  return parts;
}

function isKyronActivityId(value: string): boolean {
  const id = Number(value);

  return /^\d{1,15}$/.test(value) && Number.isSafeInteger(id) && id > 0;
}

// The CPE or Stevens template's background page, served from the app's own
// file (the one the app put in the course), once this check applied the template.
export async function getFormatBackground(runId: string, user: CurrentUser): Promise<ReviewPicture> {
  const result = (await requireVisibleRun(runId, user)).videoFormat ?? null;
  // Checked against the known formats: the name becomes part of a file path.
  const format = VIDEO_FORMATS.find((candidate) => candidate === result?.format);

  if (!result || !format || !FORMAT_IN_COURSE.has(result.status)) {
    throw new QaNotFoundError("This check did not put a CPE or Stevens template in the course.");
  }

  return { bytes: new Uint8Array(await readFormatPage(format, "background")), contentType: "image/png" };
}

export async function advanceRun(runId: string, user: CurrentUser): Promise<QaRunDetailResponse> {
  await requireVisibleRun(runId, user);
  await processNextStep(runId);

  return getRunDetail(runId, user);
}

export async function rerunRun(runId: string, user: CurrentUser): Promise<QaRunDetailResponse> {
  const previous = await requireVisibleRun(runId, user);
  const lesson = await getLesson(previous.lessonId);

  if (!lesson) {
    throw new QaNotFoundError("The QA record for this run was not found.");
  }

  // A second click, or a second tab, joins the check that is already running.
  const latest = previous.workspaceId ? await getLatestWorkspaceRun(previous.workspaceId, previous.target) : null;

  if (latest && latest.pendingSteps.length > 0) {
    return getRunDetail(latest.id, user);
  }

  if (previous.source === "kyron_mcp" && previous.target === "lesson") {
    return getRunDetail((await startKyronLessonRun(lesson, user.name)).id, user);
  }

  const snapshot =
    previous.source === "manual" && previous.snapshotId ? await getSnapshot(previous.snapshotId) : null;
  const run = await startQaRun({
    createdBy: user.name,
    lesson,
    snapshot,
    source: previous.source,
    target: previous.target,
  });

  return getRunDetail(run.id, user);
}

export async function decideFinding(
  runId: string,
  findingId: string,
  { outcome, reason }: QaFindingDecisionRequest,
  user: CurrentUser,
): Promise<QaRunDetailResponse> {
  const visible = await requireVisibleRun(runId, user);

  // QA applies its own fixes to a generated Kyron course; a person can only
  // reject a false alarm or waive a finding, which blocks nothing. Pasted
  // lessons and course setups keep "Accept change".
  if (outcome === "accepted" && isKyronLessonRun(visible)) {
    throw new QaValidationError([
      "QA applies its own fixes to a generated course. A finding can only be rejected or waived.",
    ]);
  }

  const visibleLesson = await getLesson(visible.lessonId);
  const writable = visibleLesson ? (await resolveContentSource(visible.source, visibleLesson)).writable : false;

  await updateRunOrThrow(runId, (run) => {
    const finding = run.findings.find((candidate) => candidate.id === findingId);

    if (!finding) {
      throw new QaNotFoundError("The finding was not found.");
    }

    const applyNow = outcome === "accepted" && writable && finding.proposedPatch !== null;

    return withFindingDecision(run, finding, { outcome, reason }, user, applyNow);
  });

  // A finding a reviewer rejects as wrong is a false alarm for the testing set.
  const rejected = visible.findings.find((finding) => finding.id === findingId);

  if (outcome === "rejected" && rejected) {
    await recordDefect({
      workspaceId: visible.workspaceId,
      runId,
      findingId,
      stage: visible.target === "course_setup" ? "setup" : rejected.evaluator === "media" ? "video" : "lesson",
      category: "false_alarm",
      severity: rejected.severity,
      origin: "rejected_finding",
      title: `Rejected finding: ${rejected.criterionId}${rejected.activityId ? ` in ${rejected.activityId}` : ""}`,
      expected: "No finding.",
      actual: rejected.rationale,
      evidence: reason,
      createdBy: user.name,
    });
  }

  return getRunDetail(runId, user);
}

export async function recordHumanCheck(
  runId: string,
  criterionId: string,
  { note, status }: QaHumanCheckRequest,
  user: CurrentUser,
): Promise<QaRunDetailResponse> {
  await requireVisibleRun(runId, user);
  await updateRunOrThrow(runId, (run) => {
    if (!run.humanChecks.some((check) => check.criterionId === criterionId)) {
      throw new QaNotFoundError("The human check was not found.");
    }

    return appendEvent(
      queueSteps(
        {
          ...run,
          humanChecks: run.humanChecks.map((check) =>
            check.criterionId === criterionId
              ? { ...check, status, note: note || null, decidedBy: user.name, decidedAt: new Date().toISOString() }
              : check,
          ),
        },
        [{ kind: "finalize" }],
      ),
      "info",
      `${user.name} recorded ${criterionId} as ${status}.`,
    );
  });

  return getRunDetail(runId, user);
}

// A person has reviewed the generated template and lets video rendering
// start (it uses Kyron credits). Refused if the lesson changed in Kyron since
// QA checked it: QA then checks it again first. Only this comparison uses
// the content fingerprint, so QA's own later fixes never cancel an approval.
export async function approveRender(runId: string, user: CurrentUser): Promise<QaRunDetailResponse> {
  const run = await requireVisibleRun(runId, user);

  // Rendering spends Kyron credits: only the workspace owner or the admin.
  if (run.ownerId !== user.id && user.role !== "admin") {
    throw new QaNotFoundError("The QA run was not found.");
  }

  if (!awaitsApproval(run)) {
    throw new QaConflictError("This course is not waiting for approval.");
  }

  if (run.workspaceId && (await getLatestWorkspaceRun(run.workspaceId, "lesson"))?.id !== run.id) {
    throw new QaConflictError("A newer QA check of this lesson exists. Review and approve that one instead.");
  }

  const lesson = await getLesson(run.lessonId);

  if (!lesson) {
    throw new QaNotFoundError("The QA record for this run was not found.");
  }

  const source = await resolveContentSource(run.source, lesson);

  // An approval recorded while rendering was off can be given again once it is on.
  if (run.renderApproval?.status === "approved" && !source.supportsVideo) {
    throw new QaConflictError(`The course is already approved, and nothing can be rendered yet. ${videoOffReason(source.videoBlockedBy)}`);
  }

  // QA could not check the rendered video with its budget spent.
  const overBudget = source.supportsVideo ? await renderBudgetProblem(run) : null;

  if (overBudget) {
    throw new QaConflictError(`${overBudget} No render was started, because QA could not check the video afterwards. Raise the budget, then approve again.`);
  }

  const checked = run.renderApproval?.snapshotId ? await getSnapshot(run.renderApproval.snapshotId) : null;
  const current = await source.readLesson(lesson);
  // The course the person checked must still be what Kyron has, or the
  // render would draw something else. Snapshots from before the review was
  // kept have no fingerprint; QA's content hash alone decides for them.
  const reviewChanged =
    Boolean(checked?.reviewHash) && (!current.review || reviewFingerprint(current.review) !== checked?.reviewHash);

  if (!checked || checked.contentHash !== hashPacket(current) || reviewChanged) {
    if (run.source === "kyron_mcp" && run.target === "lesson") {
      await startKyronLessonRun(lesson, user.name);
    } else {
      await startQaRun({ createdBy: user.name, lesson, snapshot: null, source: run.source, target: run.target });
    }

    throw new QaConflictError(
      "The lesson changed in Kyron since QA checked it, so QA is checking it again. Review and approve it once that check finishes.",
    );
  }

  const rubric = await getRubricPack(run.domain);

  await updateRunOrThrow(runId, (fresh) => {
    if (!awaitsApproval(fresh) || fresh.renderApproval?.snapshotId !== run.renderApproval?.snapshotId || !fresh.renderApproval) {
      throw new QaConflictError("This course is not waiting for approval.");
    }

    const approved: StoredQaRun = {
      ...fresh,
      renderApproval: {
        ...fresh.renderApproval,
        status: "approved",
        decidedBy: user.name,
        decidedAt: new Date().toISOString(),
        renderingOff: !source.supportsVideo,
      },
    };
    const outcome = computeOutcome(approved, rubric);
    // The run shows its new state at once, before a worker picks up the step.
    const next: StoredQaRun = source.supportsVideo
      ? { ...queueSteps(approved, [{ kind: "video_request" }]), stage: "video", stageMessage: "Requesting video generation…" }
      : { ...approved, stage: outcome.stage, stageMessage: outcome.message, completedAt: new Date().toISOString() };

    return appendEvent(
      next,
      "info",
      source.supportsVideo
        ? `${user.name} approved the content and scenes; requested video rendering (up to ${fresh.renderApproval.rendersAllowed} renders).`
        : `${user.name} approved the content and scenes; no video was requested. ${videoOffReason(source.videoBlockedBy)}`,
    );
  });

  await logEvent({
    category: "qa",
    event: "qa.render.approved",
    message: `${user.name} approved the content and scenes for video rendering${source.supportsVideo ? "" : " (rendering is turned off)"}.`,
    actorId: user.id,
    actorRole: user.role,
    qaRunId: run.id,
    workspaceId: run.workspaceId,
    kyronDraftId: lesson.kyronLessonId,
  });

  return getRunDetail(runId, user);
}

// Pending, or approved while rendering was off; finished QA work, no video yet.
function awaitsApproval(run: StoredQaRun): boolean {
  const approval = run.renderApproval;

  return (
    run.target === "lesson" &&
    run.pendingSteps.length === 0 &&
    run.videoJobId === null &&
    run.media === null &&
    (approval?.status === "pending" || (approval?.status === "approved" && approval.renderingOff === true))
  );
}

export async function recordAudit(
  runId: string,
  { note, outcome }: QaAuditRequest,
  user: CurrentUser,
): Promise<QaRunDetailResponse> {
  await requireVisibleRun(runId, user);
  await updateRunOrThrow(runId, (run) =>
    appendEvent(
      {
        ...run,
        audit: {
          ...run.audit,
          required: true,
          sampledAt: run.audit.sampledAt ?? new Date().toISOString(),
          outcome,
          note: note || null,
          decidedBy: user.name,
          decidedAt: new Date().toISOString(),
        },
      },
      outcome === "pass" ? "info" : "warn",
      `${user.name} audited the run: ${outcome === "pass" ? "no defects" : "defect found"}.`,
    ),
  );

  // A defect found in a run QA passed is a miss for the testing set.
  if (outcome === "defect_found") {
    const run = await requireVisibleRun(runId, user);

    await recordDefect({
      workspaceId: run.workspaceId,
      runId,
      findingId: null,
      stage: run.target === "course_setup" ? "setup" : "lesson",
      category: "qa_missed",
      severity: "major",
      origin: "audit",
      title: `Audit found a defect QA passed (${run.target === "course_setup" ? "setup" : "lesson"})`,
      expected: "QA reports the defect.",
      actual: `Run finished as ${run.stage}.`,
      evidence: note,
      createdBy: user.name,
    });
  }

  return getRunDetail(runId, user);
}

export async function attachMedia(
  runId: string,
  file: { name: string; bytes: Uint8Array },
  user: CurrentUser,
): Promise<QaRunDetailResponse> {
  if (!MEDIA_EXTENSIONS.test(file.name)) {
    throw new QaValidationError(["Upload an mp4, m4a, mp3, wav, webm, ogg or flac file."]);
  }

  if (file.bytes.byteLength === 0 || file.bytes.byteLength > MAX_TRANSCRIPTION_BYTES) {
    throw new QaValidationError(["The file must be between 1 byte and 25 MB."]);
  }

  const run = await requireVisibleRun(runId, user);

  if (run.target !== "lesson" || !run.snapshotId) {
    throw new QaConflictError("Video checks need a generated-lesson run with lesson content.");
  }

  const filePath = await saveMediaFile(runId, file.name, file.bytes);

  await updateRunOrThrow(runId, (current) =>
    appendEvent(
      queueSteps(
        {
          ...current,
          mediaFilePath: filePath,
          media: {
            fileName: file.name,
            byteSize: file.bytes.byteLength,
            source: "upload",
            status: "pending",
            transcript: null,
            message: null,
          },
        },
        [{ kind: "media_check" }],
      ),
      "info",
      `Attached ${file.name} for a narration check.`,
    ),
  );

  return getRunDetail(runId, user);
}

// Every content version across the team, for the Logs page.
export async function getContentVersionPage(page: PageRequest): Promise<QaContentVersionListResponse> {
  const result = await listContentVersions({}, page);

  return { versions: result.items, pagination: paginationMeta(page, result.totalCount) };
}

export async function getContentVersionForUser(
  versionId: string,
  user: CurrentUser,
): Promise<QaContentVersionDetail> {
  const version = await getContentVersion(versionId);
  const lesson = version ? await getLesson(version.lessonId) : null;

  if (!version || !lesson || (!isTeamReviewer(user) && lesson.ownerId !== user.id)) {
    throw new QaNotFoundError("The content version was not found.");
  }

  return version;
}

// Course setup and pasted lesson findings waiting on a person. What QA could
// not fix on a generated Kyron course waits on no one; its QA record lists
// it as "Not fixed by QA".
export async function listEscalations(): Promise<QaEscalation[]> {
  const [runs, lessons] = await Promise.all([listRuns(), listLessons()]);

  return runs.filter((run) => !isKyronLessonRun(run)).flatMap((run) => {
    const lesson = lessons.find((candidate) => candidate.id === run.lessonId);

    return run.findings
      .filter((finding) => finding.status === "escalated")
      .map((finding) => ({
        runId: run.id,
        target: run.target,
        workspaceId: run.workspaceId,
        lessonTitle: lesson?.title ?? "Untitled draft",
        domain: run.domain,
        finding,
      }));
  });
}

export async function getQaMetrics(user: CurrentUser): Promise<QaMetricsResponse> {
  const ownerId = isTeamReviewer(user) ? undefined : user.id;
  const runs = await listRuns({ ownerId, limit: 1_000 });

  return {
    generatedAt: new Date().toISOString(),
    domains: QA_DOMAINS.map((domain) => domainMetrics(domain, runs.filter((run) => run.domain === domain))),
  };
}

export function toPublicRun(run: StoredQaRun): QaRun {
  return {
    id: run.id,
    lessonId: run.lessonId,
    workspaceId: run.workspaceId,
    ownerId: run.ownerId,
    target: run.target,
    snapshotId: run.snapshotId,
    domain: run.domain,
    rubricVersion: run.rubricVersion,
    rubricApproved: run.rubricApproved,
    source: run.source,
    stage: run.stage,
    stageMessage: publicStageMessage(run),
    checks: run.checks,
    findings: run.findings,
    humanChecks: run.humanChecks,
    media: run.media,
    events: run.events,
    usage: run.usage,
    usageByPurpose: run.usageByPurpose,
    tokenBudget: run.tokenBudget,
    audit: run.audit,
    createdAt: run.createdAt,
    createdBy: run.createdBy,
    updatedAt: run.updatedAt,
    completedAt: run.completedAt,
    renderApproval: run.renderApproval ?? null,
    lengths: run.lengths ?? null,
    videoFormat: run.videoFormat ?? null,
    videoRequests: run.videoRequests ?? 0,
    renderOutcome: run.renderOutcome ?? null,
    stageSince: run.stageSince ?? run.updatedAt,
    busySince: run.busySince !== undefined ? run.busySince : run.pendingSteps.length > 0 ? run.updatedAt : null,
    currentStep: run.pendingSteps[0]?.kind ?? null,
    stopCause: stopCauseOf(run),
  };
}

// How long after it stopped a Kyron check still starts again by itself once
// Kyron is connected, and how long a pass's claim on one keeps other passes off.
const KYRON_RESTART_DAYS = 7;
const RESTART_CLAIM_MINUTES = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

// What happens next to a check stopped for the Kyron sign-in, with the same
// rules as restartChecksStoppedForKyronSignIn; null for any other run.
async function kyronRestartFor(run: StoredQaRun): Promise<QaKyronRestart | null> {
  if (stopCauseOf(run) !== "kyron_sign_in") {
    return null;
  }

  if (run.workspaceId && (await getLatestWorkspaceRun(run.workspaceId, "lesson"))?.id !== run.id) {
    return "replaced";
  }

  if (Date.now() - Date.parse(run.completedAt ?? run.updatedAt) > KYRON_RESTART_DAYS * DAY_MS) {
    return "run_again";
  }

  const signIn = await savedKyronSignIn();

  return signIn && Date.parse(run.createdAt) < Date.parse(signIn.connectedAt) ? "starting" : "on_connect";
}

// Kyron checks that stopped only because the Kyron sign-in was missing or no
// longer worked start again, as "Run QA again" would, once Kyron has been
// connected since they began: within a week of stopping, never approved, and
// still their course's latest check. A check that began after the last
// connect is left (its sign-in failed after it), so a sign-in that fails can
// start each course again at most once. Runs right after Connect Kyron and on
// every worker tick, which picks up what an earlier pass left. Starts at most
// `limit`, and none once `deadline` has passed: each start applies the
// course's video format in Kyron, which can take a while. Nothing renders: a
// render still waits for a person's approval.
export async function restartChecksStoppedForKyronSignIn({
  deadline,
  limit,
}: {
  deadline: number;
  limit: number;
}): Promise<{ started: number; left: number }> {
  const signIn = await savedKyronSignIn();

  if (!signIn) {
    return { started: 0, left: 0 };
  }

  const stopped = await listChecksStoppedForKyronSignIn({
    claimMinutes: RESTART_CLAIM_MINUTES,
    createdBefore: signIn.connectedAt,
    days: KYRON_RESTART_DAYS,
    legacyMessage: KYRON_NOT_CONNECTED_MESSAGE,
    limit,
  });
  let started = 0;
  let left = 0;

  for (const run of stopped) {
    if (Date.now() >= deadline) {
      left += 1;
      continue;
    }

    try {
      const [lesson, latest] = await Promise.all([
        getLesson(run.lessonId),
        run.workspaceId ? getLatestWorkspaceRun(run.workspaceId, "lesson") : Promise.resolve(null),
      ]);

      // Started again meanwhile ("Run QA again", another tab, another pass).
      if (!lesson || latest?.id !== run.id) {
        continue;
      }

      // Claimed first: a pass running at the same time (the worker, another
      // sign-in) finds the claim and skips the course. Writes are checked
      // against the run's version, so only one claim can win.
      const claimed = await updateRun(run.id, (current) =>
        restartClaimed(current) ? null : { ...current, restartClaimedAt: new Date().toISOString() },
      );

      if (!claimed) {
        continue;
      }

      const fresh = await startKyronLessonRun(lesson, signIn.connectedBy);

      await updateRun(fresh.id, (current) =>
        appendEvent(
          current,
          "info",
          `Started by itself because ${signIn.connectedBy} connected Kyron after the previous check stopped without it.`,
        ),
      );
      await updateRun(run.id, (current) =>
        appendEvent(current, "info", `Kyron was connected, so QA started this course's check again (run ${fresh.id}).`),
      );
      started += 1;
    } catch (error) {
      await logEvent({
        category: "qa",
        event: "qa.restart_failed",
        level: "warn",
        message: `QA could not start the check again after Kyron was connected: ${describeError(error)}`,
        qaRunId: run.id,
        workspaceId: run.workspaceId,
      });
    }
  }

  if (started > 0 || left > 0) {
    await logEvent({
      category: "qa",
      event: "qa.restarted_after_kyron_connect",
      message: `Kyron is connected, so QA started again on ${started} course${started === 1 ? "" : "s"} whose check had stopped without it${left > 0 ? `; ${left} more start on the next worker ticks` : ""}.`,
    });
  }

  return { started, left };
}

// Another pass claimed this stopped check a short while ago.
function restartClaimed(run: StoredQaRun): boolean {
  return Boolean(
    run.restartClaimedAt && Date.now() - Date.parse(run.restartClaimedAt) < RESTART_CLAIM_MINUTES * 60_000,
  );
}

async function startSetupQa({
  ownerId,
  startedBy,
  workspaceId,
}: {
  ownerId: string;
  startedBy: string;
  workspaceId: string;
}): Promise<StoredQaRun | null> {
  const workspace = await getDraftWorkspaceById(workspaceId, ownerId);

  if (!workspace || workspace.kyronDraftId) {
    return null;
  }

  await ensureProductionJob({ ownerId, title: workspace.name, workspaceId });

  const active = await getLatestWorkspaceRun(workspaceId, "course_setup");

  if (active && active.pendingSteps.length > 0) {
    return active;
  }

  return startQaRun({
    createdBy: startedBy,
    lesson: await ensureWorkspaceLesson(workspace),
    snapshot: null,
    source: "workspace_setup",
    target: "course_setup",
  });
}

function assertTimeLeftToSubmit(startedAt: number): void {
  if (Date.now() - startedAt > SUBMIT_GATE_LIMIT_MS) {
    throw new QaSubmissionGateError(
      "checking",
      "The quality check took most of this request, so the Kyron draft wasn't created yet. Submit again.",
    );
  }
}

async function driveUntilSettled(runId: string, budgetMs: number): Promise<StoredQaRun | null> {
  const deadline = Date.now() + budgetMs;
  let run = await getRun(runId);

  while (run && run.pendingSteps.length > 0 && Date.now() < deadline) {
    const advanced = await processNextStep(runId);

    if (!advanced) {
      // Another caller holds the lease; let it work briefly before looking again.
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }

    run = await getRun(runId);
  }

  return run;
}

async function ensureWorkspaceLesson(workspace: DraftWorkspace): Promise<QaLesson> {
  const existing = await findLessonByWorkspace(workspace.id);
  const title = workspace.name.trim() || "Untitled draft";

  if (existing) {
    return existing.title === title && existing.kyronLessonId === workspace.kyronDraftId
      ? existing
      : saveLesson({ ...existing, title, kyronLessonId: workspace.kyronDraftId });
  }

  return saveLesson({
    id: randomUUID(),
    title,
    domain: DEFAULT_DOMAIN,
    workspaceId: workspace.id,
    ownerId: workspace.createdBy.id,
    kyronLessonId: workspace.kyronDraftId,
    createdAt: new Date().toISOString(),
    createdBy: workspace.createdBy.name,
    latestSnapshotId: null,
    latestRunId: null,
  });
}

async function toDetail(run: StoredQaRun): Promise<QaRunDetailResponse> {
  const [lesson, snapshot, rubric, versions] = await Promise.all([
    getLesson(run.lessonId),
    run.snapshotId ? getSnapshot(run.snapshotId) : Promise.resolve(null),
    getRubricPack(run.domain),
    listContentVersions(
      { lessonId: run.lessonId, target: run.target },
      { page: 1, pageSize: RUN_VERSION_HISTORY },
    ),
  ]);

  if (!lesson) {
    throw new QaNotFoundError("The QA record for this run was not found.");
  }

  const source = await resolveContentSource(run.source, lesson);

  return {
    run: toPublicRun(run),
    lesson,
    snapshot: snapshot ? withoutReview(snapshot) : null,
    contentWritable: source.writable,
    writeBlockedBy: source.writeBlockedBy,
    pendingStepCount: run.pendingSteps.length,
    nextStepInMs: nextStepInMs(run),
    mediaUploadAvailable: mediaUploadAvailable(),
    videoRenderingOn: source.supportsVideo,
    videoBlockedBy: source.videoBlockedBy,
    kyronRestart: await kyronRestartFor(run),
    criteria: rubric.criteria.filter((criterion) => criterion.target === run.target),
    versions: versions.items,
  };
}

// The review copy is large and served by getCourseReview, not with every poll.
// Whether it could be filled in is the server's own note.
function withoutReview(snapshot: QaLessonSnapshot): QaLessonSnapshot {
  const rest = { ...snapshot };

  delete rest.review;
  delete rest.reviewUnavailable;

  return rest;
}

// Time left before a waiting run's next step may run, counted here so the
// browser's clock does not matter; null when nothing waits.
function nextStepInMs(run: StoredQaRun): number | null {
  const left = run.pendingSteps.length > 0 && typeof run.nextStepAt === "number" ? run.nextStepAt - Date.now() : 0;

  return left > 0 ? Math.ceil(left) : null;
}

async function requireOwnedWorkspace(workspaceId: string, user: CurrentUser): Promise<DraftWorkspace> {
  const workspace = await getDraftWorkspaceById(workspaceId, user.id);

  if (!workspace) {
    throw new QaNotFoundError("The draft workspace was not found.");
  }

  return workspace;
}

async function requireVisibleRun(runId: string, user: CurrentUser): Promise<StoredQaRun> {
  const run = await getRun(runId);

  if (!run || (!isTeamReviewer(user) && run.ownerId !== user.id)) {
    throw new QaNotFoundError("The QA run was not found.");
  }

  return run;
}

// Team reviewers (lib/roles.ts) see QA across the team; others see their own.
function isTeamReviewer(user: CurrentUser): boolean {
  return canReviewTeamWork(user.role);
}

function domainMetrics(domain: QaDomain, runs: StoredQaRun[]): QaDomainMetrics {
  const severities: Record<QaSeverity, number> = { critical: 0, major: 0, minor: 0 };
  const usage = { calls: 0, inputTokens: 0, outputTokens: 0, reasoningTokens: 0 };
  const latest = latestRunPerWorkspaceTarget(runs);

  for (const run of runs) {
    usage.calls += run.usage.calls;
    usage.inputTokens += run.usage.inputTokens;
    usage.outputTokens += run.usage.outputTokens;
    usage.reasoningTokens += run.usage.reasoningTokens;

    for (const finding of run.findings) {
      severities[finding.severity] += 1;
    }
  }

  return {
    domain,
    lessons: new Set(runs.map((run) => run.lessonId)).size,
    runs: runs.length,
    runsByStage: latest.reduce<QaDomainMetrics["runsByStage"]>(
      (counts, run) => ({ ...counts, [run.stage]: (counts[run.stage] ?? 0) + 1 }),
      {},
    ),
    openBlockingFindings: latest.reduce(
      (count, run) => count + run.findings.filter(isUnresolvedBlocking).length,
      0,
    ),
    // A generated Kyron course waits on no one's decision.
    pendingEscalations: latest
      .filter((run) => !isKyronLessonRun(run))
      .reduce((count, run) => count + run.findings.filter((finding) => finding.status === "escalated").length, 0),
    findingsBySeverity: severities,
    rejectedFindings: runs.reduce(
      (count, run) => count + run.findings.filter((finding) => finding.status === "rejected").length,
      0,
    ),
    audits: {
      required: runs.filter((run) => run.audit.required).length,
      completed: runs.filter((run) => run.audit.outcome === "pass" || run.audit.outcome === "defect_found").length,
      defectsFound: runs.filter((run) => run.audit.outcome === "defect_found").length,
    },
    usage,
    averageTokensPerRun: runs.length === 0 ? 0 : Math.round(totalTokens(usage) / runs.length),
  };
}

function latestRunPerWorkspaceTarget(runs: StoredQaRun[]): StoredQaRun[] {
  const latest = new Map<string, StoredQaRun>();

  for (const run of runs) {
    const key = `${run.lessonId}:${run.target}`;
    const current = latest.get(key);

    if (!current || current.createdAt < run.createdAt) {
      latest.set(key, run);
    }
  }

  return [...latest.values()];
}

// Records a person's decision on a finding and queues what follows: the fix
// and a re-check when an accepted change can be written, else finalizing.
function withFindingDecision(
  run: StoredQaRun,
  finding: QaFinding,
  { outcome, reason }: QaFindingDecisionRequest,
  user: CurrentUser,
  applyNow: boolean,
): StoredQaRun {
  const decided = {
    ...run,
    findings: run.findings.map((candidate) =>
      candidate.id === finding.id
        ? {
            ...candidate,
            status: outcome,
            decision: { outcome, reason, decidedBy: user.name, decidedAt: new Date().toISOString() },
          }
        : candidate,
    ),
  };

  return appendEvent(
    queueSteps(decided, applyNow ? [{ kind: "revise" }, { kind: "recheck" }] : [{ kind: "finalize" }]),
    "info",
    `${user.name} ${outcome} ${finding.criterionId}${reason ? `: ${reason.replace(/[.\s]+$/, "")}` : ""}.`,
  );
}

function queueSteps(run: StoredQaRun, steps: StoredQaRun["pendingSteps"]): StoredQaRun {
  const alreadyQueued = steps.every((step) =>
    run.pendingSteps.some((queued) => JSON.stringify(queued) === JSON.stringify(step)),
  );

  if (alreadyQueued) {
    return run;
  }

  const queued = { ...run, pendingSteps: [...run.pendingSteps, ...steps], completedAt: null };

  // Work queued on an idle run (a decision, a human check, an uploaded video)
  // shows what it is doing at once, as the pipeline would when that step is
  // next, instead of the settled message with a spinner beside it.
  return run.pendingSteps.length === 0 && steps[0] ? { ...queued, ...headStepStatus(steps[0]) } : queued;
}

async function updateRunOrThrow(
  runId: string,
  mutate: (run: StoredQaRun) => StoredQaRun,
): Promise<StoredQaRun> {
  const updated = await updateRun(runId, mutate);

  if (!updated) {
    throw new QaNotFoundError("The QA run was not found.");
  }

  return updated;
}

