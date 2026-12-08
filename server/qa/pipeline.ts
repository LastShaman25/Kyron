import "server-only";

import path from "node:path";

import { KyronMcpError, KyronNotConnectedError } from "@/server/kyron-mcp/errors";
import { runWithLogContext } from "@/server/logging/context";
import { courseBudgetProblem, courseBudgetShareUsed } from "@/server/production/service";
import { logEvent } from "@/server/logging/writer";
import type {
  QaContentSourceKind,
  QaFinding,
  QaLesson,
  QaLessonSnapshot,
  QaPatchProposal,
  QaRenderOutcome,
  QaRunTarget,
} from "@/types/api";

import { RenderNotSentError } from "./content-errors";
import {
  ContentSourceUnavailableError,
  resolveContentSource,
  videoOffReason,
  type LessonContentSource,
} from "./content-sources";
import {
  recordProposedVersion,
  recordReadVersion,
  recordRevisionVersion,
} from "./content-versions";
import {
  configurationProblem,
  describeError,
  isTransientKyronError,
  kyronSignInStop,
  StepInterruptedError,
} from "./errors";
import { ADMIN_CONNECTS_KYRON } from "./kyron-sign-in";
import {
  evaluatorOrderFor,
  evaluatorsAffectedBy,
  LESSON_LEVEL_EVALUATORS,
  SCRIPT_EVALUATORS,
} from "./evaluators";
import { evaluateNarrationMatch } from "./evaluators/media";
import type { EvaluationOutput } from "./evaluators/types";
import {
  applyPatch,
  autonomyPolicy,
  decideRepair,
  MAX_REPAIR_ATTEMPTS,
  type AutonomyPolicy,
  type PatchResult,
  type RepairDecision,
} from "./repair";
import {
  claimRun,
  getLesson,
  getSnapshot,
  listRunIdsWithPendingWork,
  listRuns,
  readMediaFile,
  releaseRun,
  saveMediaFile,
  saveRun,
  saveSnapshot,
  updateLesson,
  updateRun,
} from "./repository";
import {
  fieldKey,
  REVISION_AGENT_NAME,
  reviseContent,
  type Revision,
  type RevisionResult,
} from "./revision-agent";
import { getRubricPack } from "./rubrics";
import {
  advancePictureChecks,
  describePictureChecks,
  endPictureChecks,
  inspectPicture,
  onlyRedrawsLeft,
  pictureEvaluation,
  picturesSettled,
  picturesToCheck,
} from "./scene-pictures";
import { VERIFIER_NAME, verifyChanges } from "./verifier";
import {
  addUsage,
  appendEvent,
  computeOutcome,
  createRunRecord,
  isBlocking,
  courseWasRendered,
  isKyronLessonRun,
  isUnresolvedBlocking,
  mergeEvaluation,
  stageForStep,
  totalTokens,
} from "./run-records";
import { buildSnapshot, isActivityFieldPath } from "./snapshot";
import { transcribeMedia, transcriptionAvailable, TRANSCRIPTION_UNAVAILABLE } from "./transcription";
import type { QaStep, ScriptEvaluatorId, StoredQaRun, VideoPollState } from "./types";

const MAX_STEP_FAILURES = 2;
const MAX_VIDEO_POLLS = 120;
// Status checks (about 5 minutes) before a finished result counts when the
// render was never seen in progress.
const MIN_POLLS_BEFORE_RESULT = 10;
// Tries of one status check after a Kyron timeout or busy server (about 3
// minutes at the usual interval).
const MAX_POLL_HICCUPS = 6;
// Rendering takes minutes, so the run sleeps between status checks.
const DEFAULT_VIDEO_POLL_MS = 30_000;
// The pause before a failed step is tried again (QA_STEP_RETRY_MS).
const DEFAULT_STEP_RETRY_MS = 30_000;
// The first render plus one re-render after fixing the narration.
const MAX_VIDEO_RENDERS = 2;
const DRIVER_BATCH_SIZE = 2;
// Kyron lesson runs: after this many revision rounds, blocking findings that
// are still open stop being retried, so fix-and-recheck cannot loop.
const MAX_REVISION_ROUNDS = 4;
// Kyron lesson runs fix minor findings once, in the first round, at most this
// many per run, and only while less than this share of the run's token budget
// and of the course's model budget is used, so a minor fix rarely runs out of
// budget (stopRun keeps one that does from blocking the run).
const MAX_AUTO_MINOR_FIXES = 10;
const AUTO_MINOR_BUDGET_SHARE = 0.5;
// Minor findings about these are never fixed automatically: length is the
// person's choice of length level, the video's narration is fixed by a
// re-render, and QA cannot change a scene's picture or layout.
const NO_AUTO_MINOR_EVALUATORS: ReadonlySet<QaFinding["evaluator"]> = new Set(["length", "media", "human"]);
const NO_AUTO_MINOR_CRITERIA: ReadonlySet<string> = new Set(["structure.scene-setup"]);
const MAX_TRANSCRIPT_STORED = 50_000;
const AGENT_NAME = "QA agent";
const VERDICT_ORDER = ["resolves", "partial", "does_not_resolve", "introduces_error"] as const;

// "retry" keeps the step at the head of the queue for the next tick;
// waitMs keeps any caller from picking the run up again until then.
type StepResult = {
  next: QaStep[] | "retry";
  update: (run: StoredQaRun) => StoredQaRun;
  waitMs?: number;
};

type RevisionFailure = { revision: Revision; message: string };

type RevisionOutcome = {
  proposedPatch: QaPatchProposal | null;
  // null keeps the finding's status (a change that stays proposed).
  status: QaFinding["status"] | null;
  escalationReason: string | null;
  applied: boolean;
};

// A run either starts from a snapshot that already exists (pasted lesson
// content) or reads its content from the given source on its first step.
export async function startQaRun({
  createdBy,
  lesson,
  snapshot,
  source,
  target,
}: {
  createdBy: string;
  lesson: QaLesson;
  snapshot: QaLessonSnapshot | null;
  source: QaContentSourceKind;
  target: QaRunTarget;
}): Promise<StoredQaRun> {
  const rubric = await getRubricPack(lesson.domain);
  const run = await saveRun(
    createRunRecord({
      createdBy,
      lesson,
      rubric,
      snapshotId: snapshot?.id ?? null,
      source,
      steps: [{ kind: "snapshot" }],
      target,
    }),
  );

  await updateLesson(lesson.id, (current) => ({ ...current, latestRunId: run.id }));

  return run;
}

// Processes the next pending step of one run. Returns null when another
// caller holds the run or it has nothing to do.
export async function processNextStep(runId: string): Promise<StoredQaRun | null> {
  const claim = await claimRun(runId);

  if (!claim) {
    return null;
  }

  const { leaseToken, run } = claim;
  const step = run.pendingSteps[0];
  const startedAt = Date.now();

  return runWithLogContext(
    { qaRunId: run.id, workspaceId: run.workspaceId, actorId: run.ownerId },
    async () => {
      let result: StepResult;

      try {
        result = lastAttemptUnfinished(run, step)
          ? stepFailure(run, step, new StepInterruptedError(), await failedRoundShare(run, step))
          : await executeStep(run, step);
      } catch (error) {
        result = stepFailure(run, step, error, await failedRoundShare(run, step));
      }

      const released = await releaseRun(
        runId,
        leaseToken,
        (fresh) => withNextStepAt({ ...applyStepResult(fresh, result), claimsWithoutRelease: 0 }, result.waitMs),
        result.waitMs,
      );

      if (released) {
        await logStep(step, released, released.events.slice(run.events.length), Date.now() - startedAt);
      }

      return released;
    },
  );
}

// When the next step waits on outside work (a render check runs every 30 s),
// open pages can wait until then instead of asking again and again.
function withNextStepAt(run: StoredQaRun, waitMs: number | undefined): StoredQaRun {
  return { ...run, nextStepAt: waitMs !== undefined && waitMs > 0 ? Date.now() + waitMs : null };
}

// This claim follows one that was never released: the step's last attempt
// was stopped (Vercel ends a function after 300 s) or ran past its lease, so
// it counts as a failure instead of running again without end. A render
// request whose marker is set is the exception: running it again only picks
// up the render it may have started, and never sends a second one.
function lastAttemptUnfinished(run: StoredQaRun, step: QaStep): boolean {
  return (
    (run.claimsWithoutRelease ?? 0) >= 2 && !(step.kind === "video_request" && Boolean(run.videoRequestStartedAt))
  );
}

// Called by the worker: advances the runs that have waited longest.
export async function driveQaRuns(limit = DRIVER_BATCH_SIZE): Promise<number> {
  const ready = await listRunIdsWithPendingWork(limit);
  const processed = await Promise.all(ready.map((runId) => processNextStep(runId)));

  return processed.filter(Boolean).length;
}

// Keeps advancing runs until a round finds nothing to do or the deadline
// passes; no new round starts after it. A step that then runs past the
// function's time limit is caught as a stopped attempt on its next claim.
export async function driveQaRunsUntil(deadline: number): Promise<number> {
  let total = 0;

  for (;;) {
    const processed = await driveQaRuns();

    total += processed;

    if (processed === 0 || Date.now() >= deadline) {
      return total;
    }
  }
}

async function executeStep(run: StoredQaRun, step: QaStep): Promise<StepResult> {
  const lesson = await getLesson(run.lessonId);

  if (!lesson) {
    throw new ContentSourceUnavailableError("The QA lesson record is missing.");
  }

  const source = await resolveContentSource(run.source, lesson);

  if (usesModel(step) && totalTokens(run.usage) >= run.tokenBudget) {
    return stopRun(
      run,
      `The run reached its token budget (${run.tokenBudget.toLocaleString()} tokens). Raise QA_RUN_TOKEN_BUDGET or re-run.`,
    );
  }

  const overBudget = usesModel(step) && run.workspaceId ? await courseBudgetProblem(run.workspaceId) : null;

  if (overBudget) {
    return stopRun(run, overBudget);
  }

  switch (step.kind) {
    case "snapshot":
      return snapshotStep(run, lesson, source);
    case "check":
      return checkStep(run, step.evaluator, step.activityIds);
    case "decide":
      return decideStep(run, source, await courseShareForMinors(run));
    case "revise":
      return reviseStep(run, lesson, source, await courseShareForMinors(run));
    case "verify":
      return verifyStep(run, lesson, source);
    case "recheck":
      return recheckStep(run);
    case "video_request":
      return videoRequestStep(run, lesson, source);
    case "video_poll":
      return videoPollStep(run, step.attempt, lesson, source);
    case "media_check":
      return mediaCheckStep(run);
    case "finalize":
      return finalizeStep(run);
    case "pictures":
      return picturesStep(run, step.attempt, source);
  }
}

// One round of the scene picture check (scene-pictures.ts): a few pictures
// looked at, and the ones Kyron is redrawing looked for. While only redraws
// are left it comes back after the usual wait for Kyron (as a render check
// does), and it records its results once every picture is settled.
async function picturesStep(run: StoredQaRun, attempt: number, source: LessonContentSource): Promise<StepResult> {
  const read = source.readScenePicture;
  const redraw = source.redrawScenePicture;

  if (!read || !redraw) {
    return { next: [], update: (current) => current };
  }

  const snapshot = await requireSnapshot(run.snapshotId);
  const rendered = run.workspaceId
    ? courseWasRendered(await listRuns({ workspaceId: run.workspaceId, target: "lesson" }))
    : false;
  const step = await advancePictureChecks(run.pictureChecks ?? picturesToCheck(snapshot.review), {
    read: (check) => read(check.activityId, check.sceneId),
    redrawRefusal: !source.writable
      ? "QA may not change this course, so the picture was not redrawn."
      : rendered
        ? "The course's videos were already rendered, so QA did not have Kyron redraw it."
        : null,
    redraw: (check) => redraw(check.activityId, check.part, check.sceneId),
    inspect: inspectPicture,
    stopsRun: (error) => configurationProblem(error) !== null,
  });
  const settled = picturesSettled(step.checks);

  return {
    next: settled ? [] : [{ kind: "pictures", attempt: attempt + 1 }],
    waitMs: onlyRedrawsLeft(step.checks) ? videoPollIntervalMs() : undefined,
    update: (current) => {
      const noted = step.notes.reduce(
        (record, note) => appendEvent(record, "info", note),
        addUsage({ ...current, pictureChecks: step.checks }, step.usage),
      );

      if (!settled) {
        return noted;
      }

      return appendEvent(
        mergeEvaluation(noted, { evaluator: "pictures", output: pictureEvaluation(step.checks), scope: null, snapshotId: snapshot.id }),
        step.checks.some((check) => check.status === "flagged") ? "warn" : "info",
        describePictureChecks(step.checks),
      );
    },
  };
}

async function snapshotStep(
  run: StoredQaRun,
  lesson: QaLesson,
  source: LessonContentSource,
): Promise<StepResult> {
  if (run.snapshotId) {
    const snapshot = await requireSnapshot(run.snapshotId);
    const version = await recordReadVersion({ lesson, run, snapshot });
    const missing = snapshot.missingFields.length;

    return {
      next: checkSteps(evaluatorOrderFor(run.target), null),
      update: (current) =>
        appendEvent(
          current,
          missing > 0 ? "warn" : "info",
          `Snapshot has ${snapshot.activities.length} activities${missing > 0 ? `; ${missing} required field(s) are missing` : ""}.${versionNote(version)}`,
        ),
    };
  }

  const snapshot = await readLessonSnapshot(lesson, source);
  const version = await recordReadVersion({ lesson, run, snapshot });
  const description =
    source.kind === "workspace_setup"
      ? `Read the course setup with ${snapshot.references.length} source reference(s).`
      : "Read the lesson from Kyron.";
  const checks = checkSteps(evaluatorOrderFor(run.target), null);
  // A Kyron course's scene pictures are checked after its text, before QA
  // decides what to fix.
  const pictures: QaStep[] =
    isKyronLessonRun(run) && source.readScenePicture ? [{ kind: "pictures", attempt: 1 }] : [];

  return {
    next: [...checks.slice(0, -1), ...pictures, ...checks.slice(-1)],
    update: (current) =>
      appendEvent({ ...current, snapshotId: snapshot.id }, "info", `${description}${versionNote(version)}`),
  };
}

async function checkStep(
  run: StoredQaRun,
  evaluator: ScriptEvaluatorId,
  activityIds: string[] | null,
): Promise<StepResult> {
  const snapshot = await requireSnapshot(run.snapshotId);
  const output = await SCRIPT_EVALUATORS[evaluator]({
    snapshot,
    rubric: await getRubricPack(run.domain),
    activityIds,
  });

  return {
    next: [],
    update: (current) => {
      const merged = mergeEvaluation(current, { evaluator, output, scope: activityIds, snapshotId: snapshot.id });

      return appendEvent(
        addUsage(output.lengths ? { ...merged, lengths: output.lengths } : merged, output.usage),
        "info",
        describeEvaluation(evaluator, output),
      );
    },
  };
}

// The share of the course's model budget spent, which decides whether a
// Kyron lesson fixes its minor findings itself (see autoMinors). Other runs
// fix no minor findings on their own, so nothing is read for them.
async function courseShareForMinors(run: StoredQaRun): Promise<number> {
  return isKyronLessonRun(run) && run.workspaceId ? courseBudgetShareUsed(run.workspaceId) : 0;
}

// For a failed revise: the same share, so the minors the budget kept out of
// the round are not marked as tried. 1 (no minor in the round) for other
// steps or when the spend cannot be read; the round counts either way.
async function failedRoundShare(run: StoredQaRun, step: QaStep | undefined): Promise<number> {
  return step?.kind === "revise" ? courseShareForMinors(run).catch(() => 1) : 1;
}

function decideStep(run: StoredQaRun, source: LessonContentSource, courseShareUsed: number): StepResult {
  const unresolved = run.findings.filter(isUnresolvedBlocking);
  const candidates = revisionCandidates(run, source.writable, courseShareUsed);
  const kyronLesson = isKyronLessonRun(run);
  // After the last round a Kyron lesson stops retrying its open blocking
  // findings. The narration fix before a re-render has its own limit.
  const roundsUsed = kyronLesson && (run.revisionRounds ?? 0) >= MAX_REVISION_ROUNDS;
  const stopped = roundsUsed
    ? candidates.ready.filter((finding) => finding.evaluator !== "media" && finding.status !== "accepted")
    : [];
  const ready = candidates.ready.filter((finding) => !stopped.includes(finding));
  const exhausted = candidates.exhausted.map((finding) => finding.id);
  const stoppedIds = stopped.map((finding) => finding.id);
  // On a Kyron lesson nobody decides these; the QA record lists them.
  const escalatedWord = kyronLesson ? "not fixed by QA" : "escalated";

  // Keeps the verifier's note about the last attempt, if any.
  const withReason = (reason: string) => (finding: QaFinding): QaFinding => ({
    ...finding,
    status: "escalated",
    escalationReason: [reason, finding.escalationReason].filter(Boolean).join(" "),
  });
  const escalateExhausted = (current: StoredQaRun) => {
    const settled =
      exhausted.length === 0
        ? current
        : appendEvent(
            updateFindings(current, exhausted, withReason(`Still failing after ${MAX_REPAIR_ATTEMPTS} automatic fixes.`)),
            "warn",
            `${exhausted.length} finding(s) ${escalatedWord} after ${MAX_REPAIR_ATTEMPTS} fix attempts.`,
          );
    const capped =
      stoppedIds.length === 0
        ? settled
        : appendEvent(
            updateFindings(
              settled,
              stoppedIds,
              withReason(`Still open after ${MAX_REVISION_ROUNDS} revision rounds, so QA stopped retrying.`),
            ),
            "warn",
            `${stoppedIds.length} finding(s) ${escalatedWord}: QA stops retrying after ${MAX_REVISION_ROUNDS} revision rounds.`,
          );

    return noteMinorsLeft(capped);
  };

  if (ready.some((finding) => finding.evaluator !== "media")) {
    return { next: [{ kind: "revise" }, { kind: "recheck" }], update: escalateExhausted };
  }

  const narrationOpen = unresolved.filter((finding) => finding.evaluator === "media");

  // The video does not say what the approved script says: adjust the scene
  // narration where it helps, then render again. One re-render at most.
  if (narrationOpen.length > 0 && source.supportsVideo) {
    if ((run.videoRequests ?? 0) < rendersAllowed(run)) {
      return {
        next: [{ kind: "revise" }, { kind: "video_request" }],
        update: (current) =>
          appendEvent(escalateExhausted(current), "warn", "The video narration differs from the script; fixing and rendering again."),
      };
    }

    return {
      next: [{ kind: "finalize" }],
      update: (current) =>
        appendEvent(
          updateFindings(escalateExhausted(current), narrationOpen.map((finding) => finding.id), (finding) => ({
            ...finding,
            status: "escalated",
            escalationReason: "The video narration still differs from the script after a re-render.",
          })),
          "warn",
          kyronLesson
            ? "QA could not fix the narration problems after a re-render."
            : "Escalated narration problems after a re-render.",
        ),
    };
  }

  // QA's own checks and fixes are done. A generated Kyron lesson now waits for
  // a person to check its content and scenes and approve it before any video
  // is rendered (rendering uses Kyron credits). Nothing above waits for anyone.
  const awaitsRender = kyronLesson && run.videoJobId === null && run.media === null;

  if (!awaitsRender) {
    return { next: [{ kind: "finalize" }], update: escalateExhausted };
  }

  if (run.renderApproval?.status === "approved") {
    // An approval recorded while rendering was off needs a fresh go-ahead.
    if (source.supportsVideo && !run.renderApproval.renderingOff && (run.videoRequests ?? 0) < rendersAllowed(run)) {
      return { next: [{ kind: "video_request" }], update: escalateExhausted };
    }

    return {
      next: [{ kind: "finalize" }],
      update: (current) => markRenderingOff(escalateExhausted(current), source),
    };
  }

  return {
    next: [{ kind: "finalize" }],
    update: (current) => requestRenderApproval(escalateExhausted(current)),
  };
}

// The renders an approval covers: the first, and one re-render after QA fixes
// the narration. None without an approval.
// Why QA could not check a render now: the run's token budget or the course's
// model budget is spent. Null when there is room.
export async function renderBudgetProblem(run: StoredQaRun): Promise<string | null> {
  if (totalTokens(run.usage) >= run.tokenBudget) {
    return `The run reached its token budget (${run.tokenBudget.toLocaleString()} tokens).`;
  }

  return run.workspaceId ? courseBudgetProblem(run.workspaceId) : null;
}

function rendersAllowed(run: StoredQaRun): number {
  return run.renderApproval?.status === "approved"
    ? Math.min(run.renderApproval.rendersAllowed, MAX_VIDEO_RENDERS)
    : 0;
}

function requestRenderApproval(run: StoredQaRun): StoredQaRun {
  if (run.renderApproval?.status === "pending" && run.renderApproval.snapshotId === run.snapshotId) {
    return run;
  }

  return appendEvent(
    {
      ...run,
      renderApproval: {
        status: "pending",
        requestedAt: new Date().toISOString(),
        snapshotId: run.snapshotId,
        decidedBy: null,
        decidedAt: null,
        rendersAllowed: MAX_VIDEO_RENDERS,
      },
    },
    "info",
    "QA finished its checks and fixes. The content and scenes are ready for your check; video rendering waits for a person's approval.",
  );
}

function markRenderingOff(
  run: StoredQaRun,
  { supportsVideo, videoBlockedBy }: Pick<LessonContentSource, "supportsVideo" | "videoBlockedBy">,
): StoredQaRun {
  if (supportsVideo || !run.renderApproval || run.renderApproval.renderingOff) {
    return run;
  }

  return appendEvent(
    { ...run, renderApproval: { ...run.renderApproval, renderingOff: true } },
    "info",
    `The content and scenes are approved, but no video was requested. ${videoOffReason(videoBlockedBy)}`,
  );
}

// One revision round: the revision agent proposes changes for every open
// finding at once. Safe changes are written, read back and saved as a new
// content version; the rest are saved as a proposed version. A write that
// fails (Kyron too busy, the lesson changed) stops the attempt, but what was
// already written is still read back, recorded and checked; the failure is
// then handled like any failed step: tried again once, then noted.
async function reviseStep(
  run: StoredQaRun,
  lesson: QaLesson,
  source: LessonContentSource,
  courseShareUsed: number,
): Promise<StepResult> {
  // Changes an earlier attempt of this round wrote before a write failed.
  // They wait for the independent check, so their findings sit this attempt
  // out and their fields stay as written.
  const earlier = run.unverifiedChanges ?? [];
  const written = new Set(earlier.flatMap((change) => change.findingIds));
  const ready = revisionCandidates(run, source.writable, courseShareUsed).ready.filter(
    (finding) => !written.has(finding.id),
  );

  if (ready.length === 0) {
    return earlier.length > 0
      ? {
          next: [{ kind: "verify" }],
          update: (current) => ({ ...current, revisionRounds: (current.revisionRounds ?? 0) + 1 }),
        }
      : { next: [], update: (current) => current };
  }

  const snapshot = await requireSnapshot(run.snapshotId);
  // A person approved these exact changes, so they are applied as they are.
  const approved: Revision[] = ready.flatMap((finding) =>
    finding.status === "accepted" && finding.proposedPatch
      ? [{ ...finding.proposedPatch, findingIds: [finding.id] }]
      : [],
  );
  const approvedIds = new Set(approved.flatMap((revision) => revision.findingIds));
  const forAgent = ready.filter((finding) => !approvedIds.has(finding.id));
  const agent =
    forAgent.length > 0
      ? await reviseContent({
          findings: forAgent,
          lockedFields: [...approved, ...earlier].map((change) => fieldKey(change.activityId, change.fieldPath)),
          snapshot,
          target: run.target,
        })
      : null;
  const options = { policy: autonomyPolicy(), writable: source.writable };
  const plans = [...approved, ...(agent?.revisions ?? [])].map((revision) => ({
    revision,
    decision: decideRevision(revision, ready, options),
  }));
  const toApply = plans.filter((plan) => plan.decision.action === "apply").map((plan) => plan.revision);
  const proposed = plans.filter((plan) => plan.decision.action !== "apply").map((plan) => plan.revision);
  const { applied, failure, writeError } = await applyRevisions(source, lesson, toApply);
  let after: QaLessonSnapshot | null = null;

  if (applied.length > 0) {
    try {
      after = await readLessonSnapshot(lesson, source);
    } catch (error) {
      return unreadAfterWriting(source, applied, error, agent);
    }
  }

  const appliedVersion = after
    ? await recordRevisionVersion({
        author: agent ? REVISION_AGENT_NAME : `${REVISION_AGENT_NAME}, approved by a person`,
        lesson,
        model: agent?.model ?? null,
        revisions: applied,
        run,
        snapshot: after,
      })
    : null;
  const proposedVersion =
    proposed.length > 0
      ? await recordProposedVersion({
          lesson,
          model: agent?.model ?? null,
          note: source.writable
            ? "automatic fixes are turned off (QA_AUTONOMY_POLICY=propose_only)"
            : "apply them in Kyron Studio",
          revisions: proposed,
          run,
          snapshot: after ?? snapshot,
        })
      : null;
  // Changes a failed write kept from being written. Their findings are left as
  // they were, for the next attempt or the failed round's note; every other
  // finding of the round, the ones whose change was written included, gets
  // its outcome now.
  const unwritten = writeError ? toApply.filter((revision) => !applied.includes(revision)) : [];
  const settled = ready.filter((finding) => {
    const plan = plans.find((candidate) => candidate.revision.findingIds.includes(finding.id));

    return !plan || !unwritten.includes(plan.revision);
  });
  const outcomes = new Map(
    settled.map((finding) => [finding.id, revisionOutcome(finding, { agent, applied, failure, plans, toApply })]),
  );
  // The failed write is handled like any failed step, once the changes
  // written before it are recorded: tried again after a pause, or the round
  // ends and the findings left get a note.
  const failed = writeError ? stepFailure(run, { kind: "revise" }, writeError.error, courseShareUsed) : null;
  const messages: Array<{ level: "info" | "warn"; message: string }> = [];

  if (agent) {
    messages.push({
      level: "info",
      message: `Revision agent (${agent.model}) proposed ${agent.revisions.length} change(s) for ${forAgent.length} finding(s).`,
    });
  }

  if (appliedVersion) {
    messages.push({
      level: "info",
      message: `Applied and read back ${applied.length} change(s): ${applied.map(describeChange).join(", ")}. Saved as content v${appliedVersion.versionNumber}.`,
    });
  }

  if (failure) {
    messages.push({ level: "warn", message: `Stopped applying changes: ${failure.message}` });
  }

  if (writeError) {
    messages.push({
      level: "warn",
      message: `${unwritten.length} change(s) not written: ${writeFailureReason(writeError.error)}${failed?.next === "retry" ? "; QA will try again." : "."}`,
    });
  }

  if (proposedVersion) {
    messages.push({
      level: "info",
      message: `Saved ${proposed.length} unapplied change(s) as proposed content v${proposedVersion.versionNumber}${source.writable ? " for a person to review" : " to apply in Kyron Studio"}.`,
    });
  }

  for (const finding of settled) {
    const outcome = outcomes.get(finding.id);

    if (outcome?.escalationReason) {
      messages.push({
        level: "warn",
        message: `${outcomeLabel(run, finding, outcome)} ${describeFinding(finding)}: ${outcome.escalationReason}`,
      });
    }
  }

  const update = (current: StoredQaRun): StoredQaRun => {
    const revised = addUsage(
      {
        ...updateFindings(current, [...outcomes.keys()], (finding) =>
          applyOutcome(finding, outcomes.get(finding.id)),
        ),
        // A round a failed write stopped counts once it ends (stepFailure).
        ...(failed ? {} : { revisionRounds: (current.revisionRounds ?? 0) + 1 }),
        snapshotId: after?.id ?? current.snapshotId,
        // Added to what an earlier attempt of the round wrote, so the
        // independent check sees every change of the round.
        unverifiedChanges: [
          ...(current.unverifiedChanges ?? []),
          ...applied.map((revision) => ({
            activityId: revision.activityId,
            fieldPath: revision.fieldPath,
            before: revision.currentValue,
            after: revision.proposedValue,
            findingIds: revision.findingIds,
          })),
        ],
        patchedFields: [
          ...current.patchedFields,
          ...applied.map((revision) => ({ activityId: revision.activityId ?? "", fieldPath: revision.fieldPath })),
        ],
      },
      agent?.usage ? [agent.usage] : [],
    );

    return messages.reduce((next, { level, message }) => appendEvent(next, level, message), revised);
  };

  if (failed) {
    return { ...failed, update: (current) => failed.update(update(current)) };
  }

  return { next: applied.length > 0 || earlier.length > 0 ? [{ kind: "verify" }] : [], update };
}

// The course holds changes QA wrote but could not read back, so QA's copy no
// longer matches it: the run stops instead of asking a person to approve that
// copy. The tokens the revision agent used still count.
function unreadAfterWriting(
  source: Pick<LessonContentSource, "kind">,
  applied: Revision[],
  error: unknown,
  agent: RevisionResult | null,
): StepResult {
  const where = source.kind === "workspace_setup" ? "the course setup" : "Kyron";
  const stop = blocked(
    `QA wrote ${applied.length} change(s) to ${where} (${applied.map(describeChange).join(", ")}) but could not read the course back (${describeError(error).replace(/[.\s]+$/, "")}). Run QA again so it checks the course as ${where === "Kyron" ? "Kyron has it" : "it is"} now.`,
  );

  return { ...stop, update: (current) => stop.update(addUsage(current, agent?.usage ? [agent.usage] : [])) };
}

// An independent check of the changes just written. A change judged to
// introduce an error is undone and its findings stay open, so the revision
// agent tries again; they escalate only once the attempts are used up.
async function verifyStep(run: StoredQaRun, lesson: QaLesson, source: LessonContentSource): Promise<StepResult> {
  const changes = run.unverifiedChanges ?? [];

  if (changes.length === 0) {
    return { next: [], update: (current) => current };
  }

  const snapshot = await requireSnapshot(run.snapshotId);
  const { usage, verdicts } = await verifyChanges({ changes, findings: run.findings, snapshot });
  const verdictFor = (index: number) => verdicts.find((verdict) => verdict.index === index);
  const harmful = changes.flatMap((change, index) =>
    verdictFor(index)?.verdict === "introduces_error" ? [{ change, explanation: verdictFor(index)?.explanation ?? "" }] : [],
  );
  const reverted: Revision[] = [];

  for (const { change, explanation } of harmful) {
    const undo: Revision = {
      findingIds: change.findingIds,
      activityId: change.activityId,
      fieldPath: change.fieldPath,
      currentValue: change.after,
      proposedValue: change.before ?? "",
      rationale: `Reverted by the ${VERIFIER_NAME}: ${explanation}`,
      protectedField: false,
    };

    // A blank slide's old value is "": still a value to put back.
    if (change.before !== null && change.before !== undefined && (await applyPatch(source, lesson, undo)).status === "applied") {
      reverted.push(undo);
    }
  }

  const after = reverted.length > 0 ? await readLessonSnapshot(lesson, source) : null;
  const version = after
    ? await recordRevisionVersion({ author: VERIFIER_NAME, lesson, model: null, revisions: reverted, run, snapshot: after })
    : null;
  // The verifier's reason goes to the revision agent with the next attempt.
  const rejected = new Map(
    harmful.flatMap(({ change, explanation }) =>
      change.findingIds.map((findingId) => [findingId, `The independent check rejected the last fix: ${explanation}`] as const),
    ),
  );
  const summary = VERDICT_ORDER.map((name) => `${verdicts.filter((verdict) => verdict.verdict === name).length} ${name.replace(/_/g, " ")}`).join(", ");

  return {
    next: [],
    update: (current) => {
      const checked = addUsage(
        {
          ...updateFindings(current, [...rejected.keys()], (finding) => ({
            ...finding,
            status: "open",
            proposedPatch: null,
            escalationReason: rejected.get(finding.id) ?? finding.escalationReason,
          })),
          snapshotId: after?.id ?? current.snapshotId,
          unverifiedChanges: [],
          // A reverted field is back to its checked text; nothing to re-check.
          patchedFields: current.patchedFields.filter(
            (field) => !reverted.some((undo) => (undo.activityId ?? "") === field.activityId && undo.fieldPath === field.fieldPath),
          ),
        },
        [usage],
      );
      const noted = appendEvent(checked, harmful.length > 0 ? "warn" : "info", `${VERIFIER_NAME}: ${summary}.`);

      return version
        ? appendEvent(
            noted,
            "warn",
            `Reverted ${reverted.length} change(s) the ${VERIFIER_NAME} rejected (content v${version.versionNumber}); the revision agent will try again.`,
          )
        : noted;
    },
  };
}

// The revise step already re-read the content; re-run what its changes affect.
function recheckStep(run: StoredQaRun): StepResult {
  if (run.patchedFields.length === 0) {
    return { next: [{ kind: "decide" }], update: (current) => current };
  }

  const activityIds = [...new Set(run.patchedFields.map((field) => field.activityId))];
  const affected = new Set(run.patchedFields.flatMap((field) => evaluatorsAffectedBy(field.fieldPath)));

  return {
    next: checkSteps(
      evaluatorOrderFor(run.target).filter((evaluator) => affected.has(evaluator)),
      activityIds,
    ),
    update: (current) =>
      appendEvent(
        { ...current, patchedFields: [] },
        "info",
        `Re-checking what ${run.patchedFields.length} change(s) affect.`,
      ),
  };
}

async function videoRequestStep(
  run: StoredQaRun,
  lesson: QaLesson,
  source: LessonContentSource,
): Promise<StepResult> {
  // No path may start a paid render without an approval and allowance left.
  if ((run.videoRequests ?? 0) >= rendersAllowed(run) || run.renderApproval?.renderingOff) {
    return {
      next: [{ kind: "finalize" }],
      update: (current) =>
        appendEvent(requestRenderApproval(current), "warn", "Video rendering waits for a person's approval; no render was requested."),
    };
  }

  const renders = (run.videoRequests ?? 0) + 1;

  // A request interrupted after Kyron accepted it is not sent again, for the
  // first render or a re-render: polling reads the lesson's render state,
  // whatever the job id. Every finished request clears the marker. This comes
  // before the budget check: Kyron may already be rendering, and polling
  // makes no model calls (the narration check still stops at the budget).
  if (run.videoRequestStartedAt) {
    return {
      next: [{ kind: "video_poll", attempt: 1 }],
      waitMs: videoPollIntervalMs(),
      update: (current) =>
        appendEvent(
          {
            ...current,
            videoJobId: `kyron-render:interrupted:${current.id}`,
            videoRequests: renders,
            videoRequestStartedAt: null,
            videoRenderSeen: false,
            // Saved with the marker, before the request was sent.
            videoPollState: current.videoPollState ?? null,
            media: null,
            mediaFilePath: null,
            renderOutcome: null,
          },
          "warn",
          "A render request was interrupted earlier; checking Kyron's render status instead of requesting another.",
        ),
    };
  }

  // The rendered video could not be checked once the budget is spent.
  const overBudget = await renderBudgetProblem(run);

  if (overBudget) {
    return blocked(`${overBudget} No render was requested, because the video could not be checked afterwards.`);
  }

  // Kyron fails a whole video for a scene in a layout its theme cannot draw
  // (the template's pages once were): the pages are repaired first, and a
  // render that would fail is not sent. A Kyron hiccup is tried again. What
  // the repair did is noted at once: Kyron changed, whatever happens next.
  const notes = source.repairBeforeRender ? await source.repairBeforeRender(lesson) : [];

  if (notes.length > 0) {
    await updateRun(run.id, (current) => notes.reduce((state, note) => appendEvent(state, note.level, note.message), current));
  }

  const blockers = source.renderBlockers ? await source.renderBlockers(lesson) : [];

  if (blockers.length > 0) {
    return blocked(`No render was requested. ${blockers.join(" ")}`);
  }

  // Read after the repair, so the render's first check starts from it.
  const baseline = await readVideoBaseline(source, lesson);
  // The baseline is saved with the marker, so an interrupted request keeps it.
  const marked = await updateRun(run.id, (current) => ({
    ...current,
    videoRequestStartedAt: new Date().toISOString(),
    videoPollState: baseline,
  }));

  if (!marked) {
    throw new Error("The run could not be marked before requesting the render.");
  }

  let jobId: string;

  try {
    jobId = await source.requestVideo(lesson);
  } catch (error) {
    // A source that knows the request was never sent says so.
    throw error instanceof RenderNotSentError ? error : new RenderRequestError(error);
  }

  return {
    next: [{ kind: "video_poll", attempt: 1 }],
    waitMs: videoPollIntervalMs(),
    update: (current) =>
      appendEvent(
        {
          ...current,
          videoJobId: jobId,
          videoRequests: renders,
          videoRequestStartedAt: null,
          videoRenderSeen: false,
          videoPollState: baseline,
          media: null,
          mediaFilePath: null,
          renderOutcome: null,
        },
        "info",
        renders > 1 ? "Requested a re-render of the lesson video in Kyron." : "Requested video generation in Kyron.",
      ),
  };
}

// The render request itself failed, so Kyron may have accepted it. Errors
// before the request (reading the run, the budget, the marker) are not this.
class RenderRequestError extends Error {
  readonly original: unknown;

  constructor(original: unknown) {
    super(original instanceof Error ? original.message : "The render request failed.");
    this.name = "RenderRequestError";
    this.original = original;
  }
}

// What the render's first status check starts from. Without it (the read
// failed) a render is judged on what Kyron reports, as before.
async function readVideoBaseline(source: LessonContentSource, lesson: QaLesson): Promise<VideoPollState | null> {
  try {
    return source.readVideoBaseline ? await source.readVideoBaseline(lesson) : null;
  } catch {
    return null;
  }
}

async function videoPollStep(
  run: StoredQaRun,
  attempt: number,
  lesson: QaLesson,
  source: LessonContentSource,
): Promise<StepResult> {
  // Right after the request Kyron may still report the previous render (an
  // old error, or every video ready), so a result counts once the render was
  // seen in progress, or after a few checks.
  const resultCounts = run.videoRenderSeen === true || attempt >= MIN_POLLS_BEFORE_RESULT;
  const result = await source.getVideoStatus(lesson, run.videoJobId ?? "", run.videoPollState ?? null, { resultCounts });
  const remember = (current: StoredQaRun): StoredQaRun =>
    result.pollState ? { ...current, videoPollState: result.pollState } : current;
  const pollAgain = (update: (current: StoredQaRun) => StoredQaRun): StepResult => ({
    next: [{ kind: "video_poll", attempt: attempt + 1 }],
    update: (current) => update(remember(current)),
    waitMs: videoPollIntervalMs(),
  });

  if (result.status === "pending") {
    return attempt >= MAX_VIDEO_POLLS
      ? withRenderOutcome(mediaFailed(["Video generation did not finish in time.", result.detail].filter(Boolean).join(" ")), "unfinished")
      : pollAgain((current) => {
          // Rendering again after it was seen done (its captions could not be
          // read): not done after all.
          const seen = { ...current, renderOutcome: null };

          return seen.videoRenderSeen || result.inProgress === false ? seen : { ...seen, videoRenderSeen: true };
        });
  }

  if (!resultCounts) {
    return pollAgain((current) => current);
  }

  if (result.status === "failed") {
    return withRenderOutcome(mediaFailed(result.message), "failed", result.activityIds ?? []);
  }

  if (source.readRenderedNarration) {
    // Kept before the captions are read: when reading them fails, the render
    // is still done (unfinishedUnlessDone).
    await updateRun(run.id, (current) => ({ ...current, renderOutcome: renderOutcome(current, "done") }));

    const transcript = (await source.readRenderedNarration(lesson)).slice(0, MAX_TRANSCRIPT_STORED);

    return {
      next: [{ kind: "media_check" }],
      update: (current) =>
        appendEvent(
          {
            ...current,
            renderOutcome: renderOutcome(current, "done"),
            mediaFilePath: null,
            media: {
              fileName: "Kyron captions",
              byteSize: transcript.length,
              source: "kyron_mcp",
              status: "pending",
              transcript,
              message: null,
            },
          },
          "info",
          "Video rendered; checking its narration through Kyron's captions.",
        ),
    };
  }

  const video = await source.downloadVideo(lesson, run.videoJobId ?? "");
  const filePath = await saveMediaFile(run.id, video.fileName, video.bytes);

  return {
    next: [{ kind: "media_check" }],
    update: (current) =>
      appendEvent(
        {
          ...current,
          renderOutcome: renderOutcome(current, "done"),
          mediaFilePath: filePath,
          media: {
            fileName: video.fileName,
            byteSize: video.bytes.byteLength,
            source: "kyron_mcp",
            status: "pending",
            transcript: null,
            message: null,
          },
        },
        "info",
        "Video generated; checking its narration.",
      ),
  };
}

async function mediaCheckStep(run: StoredQaRun): Promise<StepResult> {
  if (!run.media || (!run.mediaFilePath && run.media.transcript === null)) {
    return mediaFailed("No video or audio file is attached.");
  }

  const snapshot = await requireSnapshot(run.snapshotId);

  // Without OPENAI_API_KEY an uploaded file cannot be transcribed, so the
  // narration check is reported as not tested rather than failed.
  if (run.mediaFilePath && !transcriptionAvailable()) {
    return narrationNotTested(snapshot.id);
  }

  // Captions from the renderer are already text; uploaded files are transcribed.
  const transcription = run.mediaFilePath
    ? await transcribeMedia(await readMediaFile(run.mediaFilePath), path.basename(run.mediaFilePath))
    : { text: run.media.transcript ?? "", usage: null };
  const output = await evaluateNarrationMatch(snapshot, transcription.text);

  return {
    next: [{ kind: "decide" }],
    update: (current) =>
      appendEvent(
        addUsage(
          {
            ...mergeEvaluation(current, { evaluator: "media", output, scope: null, snapshotId: snapshot.id }),
            media: current.media && {
              ...current.media,
              status: "checked",
              transcript: transcription.text.slice(0, MAX_TRANSCRIPT_STORED),
              message: null,
            },
          },
          [...(transcription.usage ? [transcription.usage] : []), ...output.usage],
        ),
        "info",
        describeEvaluation("media", output),
      ),
  };
}

async function finalizeStep(run: StoredQaRun): Promise<StepResult> {
  const rubric = await getRubricPack(run.domain);

  return {
    next: [],
    update: (current) => {
      const outcome = computeOutcome(current, rubric);
      const sampleAudit =
        (outcome.stage === "passed" || outcome.stage === "verified") &&
        current.audit.sampledAt === null;
      const audit = sampleAudit
        ? {
            ...current.audit,
            sampledAt: new Date().toISOString(),
            required: Math.random() < auditRate(),
          }
        : current.audit;

      return appendEvent(
        {
          ...current,
          stage: outcome.stage,
          stageMessage: outcome.message,
          completedAt: new Date().toISOString(),
          audit: audit.required && audit.outcome === null ? { ...audit, outcome: "pending" } : audit,
        },
        "info",
        `Run finished (${outcome.stage}). ${outcome.message}${sampleAudit && audit.required ? " Selected for a random audit." : ""}`,
      );
    },
  };
}

function stepFailure(run: StoredQaRun, step: QaStep, error: unknown, courseShareUsed = 1): StepResult {
  const original = error instanceof RenderRequestError || error instanceof RenderNotSentError ? error.original : error;
  const message = describeError(original);
  const configuration = configurationProblem(original);

  if (configuration) {
    const stop = kyronSignInStopResult(run, original) ?? stopRun(run, configuration);

    // Refused before Kyron took the request (not connected, rendering off):
    // there is no render to wait for, so the marker goes too.
    if (step.kind === "video_request") {
      return { ...stop, update: (current) => stop.update({ ...current, videoRequestStartedAt: null }) };
    }

    // The render was requested and its check stopped: once Kyron is
    // connected again, the page shows what Kyron has.
    return step.kind === "video_poll" ? withRenderOutcome(stop, unfinishedUnlessDone) : stop;
  }

  // Kyron may have accepted a render before the request failed, so it is not
  // retried: a retry could pay for a second render. The attempt counts. An
  // error before the request was sent is retried like any other step.
  if (step.kind === "video_request" && error instanceof RenderRequestError) {
    const failed = mediaFailed(`The video request failed (${message}). It was not retried, so no second render is paid for; run QA again to try once more.`);

    // The marker is cleared too, so a later request is not taken for this one.
    return withRenderOutcome(
      {
        ...failed,
        update: (current) =>
          failed.update({ ...current, videoRequests: (current.videoRequests ?? 0) + 1, videoRequestStartedAt: null }),
      },
      "not_sent",
    );
  }

  // Nothing reached Kyron (the run, the budget, the sign-in or the lesson
  // could not be read): tried again, at the usual interval for a Kyron
  // hiccup, and the marker goes so the retry sends the request. When an
  // earlier attempt had already saved the marker, Kyron may have that
  // request: the marker stays, so the retry picks it up instead of paying for
  // a second render.
  if (step.kind === "video_request") {
    const resuming = Boolean(run.videoRequestStartedAt);
    const unmark = (current: StoredQaRun): StoredQaRun =>
      resuming ? current : { ...current, videoRequestStartedAt: null };
    const failure = resuming ? "failed while picking up the earlier render request" : "failed before the render was requested";
    // Nothing was requested, so a Kyron hiccup is tried as often as a render
    // check is: the reads and repairs before a render are many calls.
    const tries = !resuming && isTransientKyronError(original) ? MAX_POLL_HICCUPS : MAX_STEP_FAILURES;

    if (run.stepFailures + 1 < tries) {
      return {
        next: "retry",
        waitMs: isTransientKyronError(original) ? videoPollIntervalMs() : stepRetryWaitMs(),
        update: (current) =>
          appendEvent(
            unmark({ ...current, stepFailures: current.stepFailures + 1 }),
            "warn",
            `${describeStep(step)} ${failure} (${message}); retrying.`,
          ),
      };
    }

    const stop = blocked(`${describeStep(step)} ${failure}: ${message}`);

    return { ...stop, update: (current) => stop.update(unmark(current)) };
  }

  // A paid render is not given up over a Kyron hiccup: the check is tried
  // again at the usual interval, a few times for a timeout, a busy server or
  // a check that was stopped before it finished, once for anything else.
  if (step.kind === "video_poll") {
    const tries =
      isTransientKyronError(original) || original instanceof StepInterruptedError ? MAX_POLL_HICCUPS : MAX_STEP_FAILURES;

    if (run.stepFailures + 1 < tries) {
      return {
        next: "retry",
        waitMs: videoPollIntervalMs(),
        update: (current) =>
          appendEvent({ ...current, stepFailures: current.stepFailures + 1 }, "warn", `Checking the render failed (${message}); checking again.`),
      };
    }

    return withRenderOutcome(mediaFailed(videoCheckFailed(message)), unfinishedUnlessDone);
  }

  // Tried again after a pause, so a passing problem (a busy model or Kyron)
  // has time to clear and a fast caller cannot fail the step twice at once.
  if (run.stepFailures + 1 < MAX_STEP_FAILURES) {
    return {
      next: "retry",
      waitMs: stepRetryWaitMs(),
      update: (current) =>
        appendEvent(
          { ...current, stepFailures: current.stepFailures + 1 },
          "warn",
          `${describeStep(step)} failed (${message}); retrying.`,
        ),
    };
  }

  switch (step.kind) {
    case "check":
      return {
        next: [],
        update: (current) =>
          appendEvent(
            mergeEvaluation(current, {
              evaluator: step.evaluator,
              output: notTestedOutput(step.evaluator, current, message),
              scope: step.activityIds,
              snapshotId: current.snapshotId ?? "",
            }),
            "error",
            `${describeStep(step)} could not run: ${message}`,
          ),
      };
    // Like a check: the pictures still open are not checked, the results so
    // far are kept, and QA goes on (the criterion stays not tested).
    case "pictures":
      return {
        next: [],
        update: (current) => {
          const ended = endPictureChecks(current.pictureChecks ?? [], message);

          return appendEvent(
            mergeEvaluation(
              { ...current, pictureChecks: ended.checksNow },
              { evaluator: "pictures", output: ended, scope: null, snapshotId: current.snapshotId ?? "" },
            ),
            "error",
            `${describeStep(step)} could not finish: ${message}`,
          );
        },
      };
    case "revise":
      return {
        next: [],
        update: (current) => {
          // The minors in the failed round, with the course's spend read when
          // the step failed: a minor the budget kept out is left untouched.
          const autoMinorIds = new Set(autoMinors(current, courseShareUsed).map((finding) => finding.id));
          // Changes the round wrote before a write failed are kept: their
          // findings count as applied, and the independent check and the
          // re-check run on them next.
          const kept = current.unverifiedChanges ?? [];
          const written = new Set(kept.flatMap((change) => change.findingIds));
          const unresolved = current.findings
            .filter((finding) => !written.has(finding.id) && (isRevisable(finding) || autoMinorIds.has(finding.id)))
            .map((finding) => finding.id);
          const reason = isKyronThrottled(original) ? `${KYRON_THROTTLED}.` : message;

          return appendEvent(
            {
              ...updateFindings(current, unresolved, (finding) =>
                isBlocking(finding)
                  ? {
                      ...finding,
                      proposalAttempted: true,
                      status: "escalated",
                      escalationReason: `Automatic revision failed: ${reason}`,
                    }
                  : // A suggestion a person applied stays a suggestion; it never
                    // blocks submission. A minor QA tried to fix gets a note and
                    // is not tried again.
                    {
                      ...finding,
                      status: "open",
                      escalationReason: `Not applied: ${reason}`,
                      proposalAttempted: autoMinorIds.has(finding.id) || finding.proposalAttempted,
                    },
              ),
              // The failed round counts, so it is not started again without end.
              revisionRounds: (current.revisionRounds ?? 0) + 1,
              pendingSteps: kept.length > 0 ? [{ kind: "verify" }, ...current.pendingSteps] : current.pendingSteps,
            },
            "error",
            `Revision failed: ${reason}`,
          );
        },
      };
    case "media_check":
      return mediaFailed(videoCheckFailed(message));
    default:
      return stopRun(run, `${describeStep(step)} failed: ${message}`);
  }
}

// A suggestion a person applied, still being written or checked.
function isPendingSuggestion(finding: QaFinding): boolean {
  return (
    !isBlocking(finding) &&
    finding.decision?.outcome === "accepted" &&
    (finding.status === "accepted" || finding.status === "open")
  );
}

// Stops a run that cannot go on. When the only work left is a suggestion a
// person applied to a course setup, the run finishes with its earlier outcome
// and the suggestion is marked, so a suggestion never blocks submission. A
// Kyron lesson stopped during QA's own fixes, with nothing blocking left,
// goes on to the person's check of the course instead (stopFixes).
function stopRun(run: StoredQaRun, message: string): StepResult {
  if (stoppedInFixesOnly(run)) {
    return stopFixes(message);
  }

  const suggestionOnly =
    run.target === "course_setup" &&
    !run.findings.some(isUnresolvedBlocking) &&
    run.findings.some(isPendingSuggestion);

  if (!suggestionOnly) {
    return blocked(message);
  }

  return {
    next: [{ kind: "finalize" }],
    update: (current) =>
      appendEvent(
        {
          ...updateFindings(
            current,
            current.findings.filter(isPendingSuggestion).map((finding) => finding.id),
            (finding) => {
              if (finding.status === "accepted") {
                return { ...finding, status: "open", escalationReason: `Not applied: ${message}` };
              }

              // Written but not re-checked. A change the verifier undid has no
              // patch left and keeps its own note.
              return finding.proposedPatch
                ? { ...finding, proposedPatch: null, escalationReason: `Applied, but not re-checked: ${message}` }
                : finding;
            },
          ),
          pendingSteps: [{ kind: "finalize" }],
        },
        "warn",
        `Stopped working on the applied suggestion: ${message}`,
      ),
  };
}

// A Kyron lesson stopped inside a revision round (the revise, the independent
// check or the re-check after them; run.pendingSteps[0] is the stopped step)
// before anyone approved it, with no blocking finding left to fix and none
// changed by QA: only QA's own minor fixes. Its first checks, the re-checks
// after a blocking fix and anything after an approval still block. Nothing
// revisable is left, so the decide step that follows starts no new round and
// cannot come back here.
function stoppedInFixesOnly(run: StoredQaRun): boolean {
  const step = run.pendingSteps[0];
  const inRound =
    step?.kind === "revise" ||
    step?.kind === "verify" ||
    ((step?.kind === "check" || step?.kind === "recheck") && (run.revisionRounds ?? 0) > 0);

  return (
    inRound &&
    isKyronLessonRun(run) &&
    !run.renderApproval &&
    run.videoJobId === null &&
    !run.findings.some(isRevisable) &&
    !run.findings.some((finding) => isBlocking(finding) && finding.repairAttempts > 0)
  );
}

// Ends the round instead of blocking, so the course still reaches the person's
// check: each minor finding the round took on gets a note saying whether its
// change was written, and the round counts, so no minor is fixed again.
function stopFixes(message: string): StepResult {
  return {
    next: [{ kind: "decide" }],
    update: (current) => {
      const round = new Set(roundMinors(current).map((finding) => finding.id));

      return appendEvent(
        {
          ...current,
          findings: current.findings.map((finding) => {
            if (isBlocking(finding) || finding.status !== "open" || finding.decision !== null) {
              return finding;
            }

            // Stopped before the revision agent ran.
            if (round.has(finding.id)) {
              return { ...finding, proposalAttempted: true, escalationReason: `Not applied: ${message}` };
            }

            // Written but not re-checked. A change the independent check undid
            // has no patch left and keeps its own note; a finding its re-check
            // already reported again on the changed course is left for decide.
            return finding.repairAttempts > 0 &&
              finding.proposedPatch &&
              !finding.escalationReason &&
              finding.snapshotId !== current.snapshotId
              ? {
                  ...finding,
                  proposalAttempted: true,
                  proposedPatch: null,
                  escalationReason: `Applied, but not re-checked: ${message}`,
                }
              : finding;
          }),
          revisionRounds: Math.max(current.revisionRounds ?? 0, 1),
          unverifiedChanges: [],
          patchedFields: [],
          pendingSteps: [{ kind: "decide" }],
        },
        "warn",
        `Stopped QA's fixes: ${message}`,
      );
    },
  };
}

function applyStepResult(run: StoredQaRun, result: StepResult): StoredQaRun {
  const pendingSteps =
    result.next === "retry" ? run.pendingSteps : [...result.next, ...run.pendingSteps.slice(1)];
  const updated = result.update({
    ...run,
    pendingSteps,
    stepFailures: result.next === "retry" ? run.stepFailures : 0,
  });

  if (updated.pendingSteps.length === 0) {
    return updated;
  }

  return { ...updated, ...headStepStatus(updated.pendingSteps[0]) };
}

// The stage and message a run shows while a step is next in line.
export function headStepStatus(step: QaStep): Pick<StoredQaRun, "stage" | "stageMessage"> {
  return { stage: stageForStep(step), stageMessage: `${describeStep(step)}…` };
}

function blocked(message: string): StepResult {
  return {
    next: [],
    update: (current) =>
      appendEvent(
        { ...current, pendingSteps: [], stage: "blocked", stageMessage: message, completedAt: new Date().toISOString() },
        "error",
        message,
      ),
  };
}

// How a Kyron check stops when the Kyron sign-in is missing or no longer
// works; null for other errors, and for a stop during QA's own fixes, which
// still goes on to the person's check (stopRun). The stop is marked, so
// connecting Kyron starts the check again, only before anyone approved it: a
// fresh check would drop the approval, or a render already paid for, so the
// person chooses Run QA again once the admin has connected Kyron. The
// error's own words, which may tell the admin to connect Kyron again, go on
// the QA record.
function kyronSignInStopResult(run: StoredQaRun, error: unknown): StepResult | null {
  const cause = kyronSignInStop(error);

  if (!cause || !isKyronLessonRun(run) || stoppedInFixesOnly(run)) {
    return null;
  }

  const restartable = !run.renderApproval && run.videoJobId === null;
  const stop = restartable ? stoppedForKyronSignIn(cause) : blocked(`${cause} ${ADMIN_CONNECTS_KYRON}`);

  if (error instanceof KyronNotConnectedError) {
    return stop;
  }

  return { ...stop, update: (current) => appendEvent(stop.update(current), "warn", `Details: ${describeError(error)}`) };
}

// Stops a Kyron check that cannot go on without a working Kyron sign-in,
// marked so that connecting Kyron starts it again
// (restartChecksStoppedForKyronSignIn in service.ts).
function stoppedForKyronSignIn(message: string): StepResult {
  const stop = blocked(message);

  return { ...stop, update: (current) => ({ ...stop.update(current), stopCause: "kyron_sign_in" }) };
}

function narrationNotTested(snapshotId: string): StepResult {
  const output: EvaluationOutput = {
    checks: [
      {
        criterionId: "media.narration-match",
        evaluator: "media",
        activityId: null,
        status: "not_tested",
        summary: TRANSCRIPTION_UNAVAILABLE,
      },
    ],
    findings: [],
    usage: [],
  };

  return {
    next: [{ kind: "decide" }],
    update: (current) =>
      appendEvent(
        {
          ...mergeEvaluation(current, { evaluator: "media", output, scope: null, snapshotId }),
          media: current.media && { ...current.media, message: TRANSCRIPTION_UNAVAILABLE },
        },
        "warn",
        `Video narration not tested: ${TRANSCRIPTION_UNAVAILABLE}`,
      ),
  };
}

// An error's own text ("fetch failed") as a sentence that says what stopped.
function videoCheckFailed(message: string): string {
  return `The video check could not finish: ${message.replace(/[.\s]+$/, "")}.`;
}

// How the run's latest render ended, for the course page (see QaRenderOutcome).
function renderOutcome(
  run: StoredQaRun,
  status: QaRenderOutcome["status"],
  failedActivityIds: string[] = [],
): QaRenderOutcome {
  // No step changes the course while a render runs, so the run's copy is the
  // one the render was requested from.
  return {
    status,
    render: run.videoRequests ?? 0,
    at: new Date().toISOString(),
    failedActivityIds,
    snapshotId: run.snapshotId ?? null,
  };
}

// A step's result that also records how the render ended, after its own
// update. status may depend on the run (see unfinishedUnlessDone); a render
// already recorded as done keeps that record.
function withRenderOutcome(
  result: StepResult,
  status: QaRenderOutcome["status"] | ((run: StoredQaRun) => QaRenderOutcome["status"]),
  failedActivityIds: string[] = [],
): StepResult {
  return {
    ...result,
    update: (current) => {
      const updated = result.update(current);
      const value = typeof status === "function" ? status(updated) : status;

      return {
        ...updated,
        renderOutcome:
          value === "done" && updated.renderOutcome?.status === "done"
            ? updated.renderOutcome
            : renderOutcome(updated, value, failedActivityIds),
      };
    },
  };
}

// A render check that ended without a verdict: done when this render was
// already seen done (only reading its captions failed), unfinished otherwise.
function unfinishedUnlessDone(run: StoredQaRun): QaRenderOutcome["status"] {
  const outcome = run.renderOutcome ?? null;

  return outcome?.status === "done" && outcome.render === (run.videoRequests ?? 0) ? "done" : "unfinished";
}

function mediaFailed(message: string): StepResult {
  return {
    next: [{ kind: "finalize" }],
    update: (current) =>
      appendEvent(
        {
          ...current,
          media: current.media
            ? { ...current.media, status: "failed", message }
            : { fileName: "Kyron render", byteSize: 0, source: "kyron_mcp", status: "failed", transcript: null, message },
        },
        "error",
        `Video check failed: ${message}`,
      ),
  };
}

async function readLessonSnapshot(
  lesson: QaLesson,
  source: LessonContentSource,
): Promise<QaLessonSnapshot> {
  const snapshot = await saveSnapshot(
    buildSnapshot({
      createdBy: AGENT_NAME,
      lessonId: lesson.id,
      packet: await source.readLesson(lesson),
      source: source.kind,
    }),
  );

  await updateLesson(lesson.id, (current) => ({ ...current, latestSnapshotId: snapshot.id }));

  return snapshot;
}

async function requireSnapshot(snapshotId: string | null): Promise<QaLessonSnapshot> {
  const snapshot = snapshotId ? await getSnapshot(snapshotId) : null;

  if (!snapshot) {
    throw new ContentSourceUnavailableError("The lesson snapshot for this run is missing.");
  }

  return snapshot;
}

function checkSteps(
  evaluators: readonly ScriptEvaluatorId[],
  activityIds: string[] | null,
): QaStep[] {
  return [
    ...evaluators.map((evaluator) => ({
      kind: "check" as const,
      evaluator,
      activityIds: LESSON_LEVEL_EVALUATORS.has(evaluator) ? null : activityIds,
    })),
    { kind: "decide" as const },
  ];
}

// Unresolved blocking findings, plus any finding a person accepted. On a
// course setup a minor suggestion is fixed only when someone applies it; a
// Kyron lesson also fixes its minor findings itself (see autoMinors).
function isRevisable(finding: QaFinding): boolean {
  return isUnresolvedBlocking(finding) || finding.status === "accepted";
}

// A minor finding a Kyron lesson run fixes on its own, without anyone
// applying it. Strict, so a fix never starts an endless fix-and-recheck loop
// or a change after the person's approval: before any approval, in the first
// revision round only, once per finding, on a text field of one activity
// (never lesson-wide settings), and not about length, the video's narration
// or a scene's setup. Whether the course can be written is checked with the
// source (revisionCandidates).
function isAutoMinor(run: StoredQaRun, finding: QaFinding): boolean {
  return (
    isKyronLessonRun(run) &&
    !run.renderApproval &&
    (run.revisionRounds ?? 0) === 0 &&
    !isBlocking(finding) &&
    finding.status === "open" &&
    finding.decision === null &&
    finding.activityId !== null &&
    finding.fieldPath !== null &&
    isActivityFieldPath(finding.fieldPath) &&
    !NO_AUTO_MINOR_EVALUATORS.has(finding.evaluator) &&
    !NO_AUTO_MINOR_CRITERIA.has(finding.criterionId) &&
    finding.repairAttempts === 0 &&
    !finding.proposalAttempted &&
    !finding.escalationReason
  );
}

// The minor findings this run fixes on its own: at most a few, and only while
// most of its token budget and of its course's model budget (courseShareUsed,
// the share spent) is left.
function autoMinors(run: StoredQaRun, courseShareUsed: number): QaFinding[] {
  if (
    totalTokens(run.usage) >= run.tokenBudget * AUTO_MINOR_BUDGET_SHARE ||
    courseShareUsed >= AUTO_MINOR_BUDGET_SHARE
  ) {
    return [];
  }

  return roundMinors(run);
}

// The minor findings a first revision round takes on, whatever the budgets.
function roundMinors(run: StoredQaRun): QaFinding[] {
  return run.findings.filter((finding) => isAutoMinor(run, finding)).slice(0, MAX_AUTO_MINOR_FIXES);
}

// Findings the revision agent should work on now, and the blocking findings
// that already used up their automatic attempts.
function revisionCandidates(
  run: StoredQaRun,
  writable: boolean,
  courseShareUsed: number,
): { ready: QaFinding[]; exhausted: QaFinding[] } {
  const ready: QaFinding[] = [];
  const exhausted: QaFinding[] = [];
  // Fixed only where QA can write; otherwise they stay as they are.
  const minors = new Set(writable ? autoMinors(run, courseShareUsed).map((finding) => finding.id) : []);

  for (const finding of run.findings) {
    if (minors.has(finding.id)) {
      ready.push(finding);
    } else if (!isRevisable(finding)) {
      continue;
    } else if (!writable) {
      if (!finding.proposalAttempted) {
        ready.push(finding);
      }
    } else if (finding.status === "accepted" || finding.repairAttempts < MAX_REPAIR_ATTEMPTS) {
      ready.push(finding);
    } else if (isBlocking(finding)) {
      exhausted.push(finding);
    }
  }

  return { ready, exhausted };
}

// A change is applied only when every finding it resolves allows that.
function decideRevision(
  revision: Revision,
  findings: QaFinding[],
  options: { policy: AutonomyPolicy; writable: boolean },
): RepairDecision {
  const decisions = findings
    .filter((finding) => revision.findingIds.includes(finding.id))
    .map((finding) =>
      decideRepair({ status: finding.status, proposedPatch: revision }, options),
    );

  return decisions.find((decision) => decision.action !== "apply") ?? { action: "apply" };
}

// Writes changes in order. A concurrent edit stops the round so nothing is
// written over a person's change. A write that throws (Kyron too busy, the
// lesson changed under the write, a dropped connection) stops it too, and the
// changes written before it come back with the error, so they are kept.
async function applyRevisions(
  source: LessonContentSource,
  lesson: QaLesson,
  revisions: Revision[],
): Promise<{ applied: Revision[]; failure: RevisionFailure | null; writeError: { error: unknown } | null }> {
  const applied: Revision[] = [];

  for (const revision of revisions) {
    let result: PatchResult;

    try {
      result = await applyPatch(source, lesson, revision);
    } catch (error) {
      return { applied, failure: null, writeError: { error } };
    }

    if (result.status !== "applied") {
      return { applied, failure: { revision, message: result.message }, writeError: null };
    }

    applied.push(revision);
  }

  return { applied, failure: null, writeError: null };
}

// How a refused or failed write reads on the timeline and the QA record.
const KYRON_THROTTLED = "Kyron refused the change: too many requests";

// Kyron still answered "too many requests" (HTTP 429) after the Kyron
// client's own pauses and retries.
function isKyronThrottled(error: unknown): boolean {
  return error instanceof KyronMcpError && /\bHTTP 429\b/.test(error.message);
}

// A failed write in words for the course team, without a closing full stop.
function writeFailureReason(error: unknown): string {
  return isKyronThrottled(error) ? KYRON_THROTTLED : describeError(error).replace(/[.\s]+$/, "");
}

// What one revision round means for a finding: applied (re-checked next),
// still proposed, or escalated with a reason.
function revisionOutcome(
  finding: QaFinding,
  {
    agent,
    applied,
    failure,
    plans,
    toApply,
  }: {
    agent: RevisionResult | null;
    applied: Revision[];
    failure: RevisionFailure | null;
    plans: Array<{ revision: Revision; decision: RepairDecision }>;
    toApply: Revision[];
  },
): RevisionOutcome {
  const plan = plans.find((candidate) => candidate.revision.findingIds.includes(finding.id));
  const proposedPatch = plan ? toPatch(plan.revision) : null;
  // A minor finding QA fixes on its own is never escalated: it stays open
  // with a note saying why QA left it. Blocking findings and suggestions a
  // person accepted escalate as before.
  const escalate = (escalationReason: string): RevisionOutcome =>
    isBlocking(finding) || finding.status === "accepted"
      ? { proposedPatch, status: "escalated", escalationReason, applied: false }
      : { proposedPatch, status: "open", escalationReason, applied: false };

  if (!plan && finding.evaluator === "media") {
    return { proposedPatch: null, status: null, escalationReason: null, applied: false };
  }

  if (!plan) {
    const reason = agent?.unresolved.find((item) => item.findingId === finding.id)?.reason;

    return escalate(reason ? `The revision agent could not fix this: ${reason}` : "No automatic fix could be proposed.");
  }

  if (applied.includes(plan.revision)) {
    return { proposedPatch, status: "open", escalationReason: null, applied: true };
  }

  if (failure && toApply.includes(plan.revision)) {
    const message =
      failure.revision === plan.revision
        ? failure.message
        : "Not applied because another change in the same revision hit a concurrent edit.";

    // A suggestion a person applied stays a suggestion; it never blocks
    // submission. Its change is dropped because the field moved on.
    return isBlocking(finding)
      ? escalate(message)
      : { proposedPatch: null, status: "open", escalationReason: message, applied: false };
  }

  if (plan.decision.action === "escalate") {
    return escalate(plan.decision.reason);
  }

  // The content cannot be written here; the change stays proposed.
  return { proposedPatch, status: null, escalationReason: null, applied: false };
}

// How the timeline names a finding QA did not fix this round.
function outcomeLabel(run: StoredQaRun, finding: QaFinding, outcome: RevisionOutcome): string {
  if (outcome.status === "escalated") {
    return isKyronLessonRun(run) ? "Could not fix" : "Escalated";
  }

  return isBlocking(finding) || finding.status === "accepted"
    ? "Did not apply the suggestion for"
    : "Left the minor finding";
}

// A minor finding QA changed once that is still open after the re-check (or
// was not re-checked): QA does not try again, and the note says so (Kyron
// lesson runs).
function noteMinorsLeft(run: StoredQaRun): StoredQaRun {
  if (!isKyronLessonRun(run)) {
    return run;
  }

  const left = run.findings
    .filter(
      (finding) =>
        !isBlocking(finding) &&
        finding.status === "open" &&
        finding.decision === null &&
        finding.repairAttempts > 0 &&
        !finding.escalationReason,
    )
    .map((finding) => finding.id);

  return left.length === 0
    ? run
    : updateFindings(run, left, (finding) => ({
        ...finding,
        escalationReason: "QA changed this once and does not change a minor finding twice.",
      }));
}

function applyOutcome(finding: QaFinding, outcome: RevisionOutcome | undefined): QaFinding {
  if (!outcome) {
    return finding;
  }

  return {
    ...finding,
    proposedPatch: outcome.proposedPatch,
    proposalAttempted: true,
    status: outcome.status ?? finding.status,
    // A fix that was written clears the note about an earlier rejected attempt.
    escalationReason: outcome.applied ? null : (outcome.escalationReason ?? finding.escalationReason),
    repairAttempts: finding.repairAttempts + (outcome.applied ? 1 : 0),
  };
}

function toPatch(revision: Revision): QaPatchProposal {
  return {
    activityId: revision.activityId,
    fieldPath: revision.fieldPath,
    currentValue: revision.currentValue,
    proposedValue: revision.proposedValue,
    rationale: revision.rationale,
    protectedField: revision.protectedField,
  };
}

function updateFindings(
  run: StoredQaRun,
  ids: string[],
  update: (finding: QaFinding) => QaFinding,
): StoredQaRun {
  return {
    ...run,
    findings: run.findings.map((finding) => (ids.includes(finding.id) ? update(finding) : finding)),
  };
}

function notTestedOutput(
  evaluator: ScriptEvaluatorId,
  run: StoredQaRun,
  message: string,
): EvaluationOutput {
  const criteria = [...new Set(run.checks.filter((check) => check.evaluator === evaluator).map((check) => check.criterionId))];
  const fallback: Record<ScriptEvaluatorId, string[]> = {
    course_setup: [
      "setup.source-fidelity",
      "setup.objective-measurable",
      "setup.audience-grounded",
      "setup.scope-fit",
      "setup.title-clear",
    ],
    structural: [
      "structure.required-fields",
      "structure.no-placeholders",
      "structure.question-integrity",
      "structure.scene-setup",
      "structure.teaching-content",
    ],
    length: ["length.video-fit", "length.activity-fit", "length.practice-fit"],
    alignment: ["alignment.objective-coverage", "pedagogy.audience-fit"],
    assessment: ["assessment.key-correct", "assessment.single-best-answer"],
    fidelity: ["accuracy.claims-supported"],
    consistency: ["consistency.cross-field"],
  };

  return {
    checks: (criteria.length > 0 ? criteria : fallback[evaluator]).map((criterionId) => ({
      criterionId,
      evaluator,
      activityId: null,
      status: "not_tested" as const,
      summary: `Check could not run: ${message}`,
    })),
    findings: [],
    usage: [],
  };
}

function usesModel(step: QaStep): boolean {
  return (
    (step.kind === "check" && step.evaluator !== "structural") ||
    step.kind === "revise" ||
    step.kind === "verify" ||
    step.kind === "media_check" ||
    step.kind === "pictures"
  );
}

function describeStep(step: QaStep): string {
  switch (step.kind) {
    case "snapshot":
      return "Reading the lesson";
    case "check":
      return `Running ${step.evaluator} checks`;
    case "decide":
      return "Reviewing findings";
    case "revise":
      return "Revising the content";
    case "verify":
      return "Checking the fixes independently";
    case "recheck":
      return "Re-checking revised content";
    case "video_request":
      return "Requesting video generation";
    case "video_poll":
      return "Waiting for video generation";
    case "media_check":
      return "Checking video narration";
    case "finalize":
      return "Finishing the run";
    case "pictures":
      return "Checking the scene pictures";
  }
}

function describeEvaluation(evaluator: string, output: EvaluationOutput): string {
  const failed = output.checks.filter((check) => check.status === "fail").length;
  const notTested = output.checks.filter((check) => check.status === "not_tested").length;

  return `${evaluator} checks: ${output.checks.length} result(s), ${failed} failed, ${notTested} not tested, ${output.findings.length} finding(s).`;
}

function describeChange(revision: Revision): string {
  return `${revision.fieldPath}${revision.activityId ? ` in ${revision.activityId}` : ""}`;
}

function versionNote(version: { versionNumber: number } | null): string {
  return version ? ` Recorded as content v${version.versionNumber}.` : "";
}

function describeFinding(finding: QaFinding): string {
  return `${finding.criterionId}${finding.activityId ? ` in ${finding.activityId}` : ""}`;
}

function videoPollIntervalMs(): number {
  const value = Number(process.env.QA_VIDEO_POLL_MS);

  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_VIDEO_POLL_MS;
}

function stepRetryWaitMs(): number {
  const value = Number(process.env.QA_STEP_RETRY_MS);

  return process.env.QA_STEP_RETRY_MS?.trim() && Number.isFinite(value) && value >= 0 ? value : DEFAULT_STEP_RETRY_MS;
}

function auditRate(): number {
  const value = Number(process.env.QA_AUDIT_RATE);

  return Number.isFinite(value) && value >= 0 && value <= 1 ? value : 0.1;
}

async function logStep(
  step: QaStep,
  run: StoredQaRun,
  newEvents: StoredQaRun["events"],
  durationMs: number,
): Promise<void> {
  // Only this step's own timeline entry describes it; otherwise use its name.
  const latest = newEvents.at(-1);
  const finished = run.pendingSteps.length === 0;

  await logEvent({
    category: "qa",
    event: finished ? "qa.run.finished" : `qa.step.${step.kind}`,
    level: run.stage === "blocked" || run.stage === "error" ? "error" : latest?.level ?? "info",
    message: `${run.target === "course_setup" ? "Setup" : "Lesson"} QA — ${latest?.message ?? describeStep(step)}`,
    durationMs,
    data: {
      step: step.kind,
      stage: run.stage,
      findings: run.findings.length,
      blockingFindings: run.findings.filter(isUnresolvedBlocking).length,
      tokens: totalTokens(run.usage),
    },
  });
}
