import "server-only";

import { canReviewTeamWork } from "@/lib/roles";
import { LESSON_CHECK_WAITING_MESSAGE, productionJobLocation } from "@/lib/work-location";
import { getDraftWorkspaceById } from "@/server/drafts/workspaces/repository";
import type { CurrentUser } from "@/server/identity/current-user";
import { logEvent } from "@/server/logging/writer";
import { publicStageMessage } from "@/server/qa/kyron-sign-in";
import { getLatestWorkspaceRun } from "@/server/qa/repository";
import { isKyronLessonRun } from "@/server/qa/run-records";
import type { StoredQaRun } from "@/server/qa/types";
import type { DraftWorkspace, ProductionJob, ProductionJobStep, ProductionStage } from "@/types/api";

import {
  getDraftBuildState,
  getJobByWorkspace,
  getWorkspaceCostUsd,
  insertJobIfMissing,
  listActiveJobs,
  listJobs,
  listWorkspacesWithoutJobs,
  saveJob,
  touchJob,
} from "./repository";

const DEFAULT_COURSE_BUDGET_USD = 1;
const SCHEDULER_BATCH_SIZE = 10;
const MAX_JOB_EVENTS = 100;

export type ProductionState = Pick<ProductionJob, "stage" | "stageMessage" | "needs"> & {
  currentStep: ProductionJobStep | null;
};

// One job per course. Created when its course setup is first checked, so
// single drafts and batches both enter the pipeline the same way.
export async function ensureProductionJob({
  ownerId,
  title,
  workspaceId,
}: {
  ownerId: string;
  title: string;
  workspaceId: string;
}): Promise<void> {
  const now = new Date().toISOString();

  await insertJobIfMissing({
    workspaceId,
    ownerId,
    title,
    stage: "setup",
    stageMessage: "Waiting for a course setup.",
    needs: [],
    kyronDraftId: null,
    setupRunId: null,
    lessonRunId: null,
    costUsd: 0,
    budgetUsd: courseBudgetUsd(),
    events: [{ at: now, stage: "setup", message: "Production job created." }],
    createdAt: now,
    updatedAt: now,
  });
}

// Scheduler tick: brings every active job up to date with its course's
// records and logs each stage change. Ready courses leave the active set.
export async function advanceProductionJobs(limit = SCHEDULER_BATCH_SIZE): Promise<number> {
  for (const missing of await listWorkspacesWithoutJobs(limit)) {
    await ensureProductionJob(missing);
  }

  let changed = 0;

  for (const job of await listActiveJobs(limit)) {
    const workspace = await getDraftWorkspaceById(job.workspaceId, job.ownerId);
    const [setupRun, lessonRun, costUsd] = await Promise.all([
      getLatestWorkspaceRun(job.workspaceId, "course_setup"),
      getLatestWorkspaceRun(job.workspaceId, "lesson"),
      getWorkspaceCostUsd(job.workspaceId),
    ]);
    const build = workspace?.kyronDraftId ? await getDraftBuildState(workspace.kyronDraftId) : null;
    const state = productionStateFor({
      workspace,
      draftStatus: build?.status ?? null,
      kyronFailedActivities: build?.failedActivities ?? 0,
      setupRun,
      lessonRun,
      costUsd,
      budgetUsd: job.budgetUsd,
    });
    const next: ProductionJob = {
      ...job,
      ...state,
      title: workspace?.name ?? job.title,
      kyronDraftId: workspace?.kyronDraftId ?? null,
      setupRunId: setupRun?.id ?? null,
      lessonRunId: lessonRun?.id ?? null,
      costUsd,
    };

    if (
      state.stage === job.stage &&
      state.stageMessage === job.stageMessage &&
      state.currentStep?.kind === job.currentStep?.kind
    ) {
      await touchJob(job.id);
      continue;
    }

    const now = new Date().toISOString();
    // Where the work is now, so the row's clock restarts when it moves within
    // a stage (Kyron's build hands over to QA, a person's turn to a re-check).
    const place = productionJobLocation(next)?.place ?? null;

    await saveJob(
      {
        ...next,
        updatedAt: now,
        events: [...job.events, { at: now, stage: state.stage, message: state.stageMessage, place }].slice(
          -MAX_JOB_EVENTS,
        ),
      },
      state.stage !== "ready",
    );
    await logEvent({
      category: "qa",
      event: "production.stage",
      level: state.stage === "blocked" ? "warn" : "info",
      message: `${next.title}: ${state.stage} — ${state.stageMessage}`,
      workspaceId: job.workspaceId,
      kyronDraftId: next.kyronDraftId,
      data: { from: job.stage, to: state.stage, needs: state.needs, costUsd },
    });
    changed += 1;
  }

  return changed;
}

// Stops further model calls for a course once it has spent its budget.
export async function courseBudgetProblem(workspaceId: string): Promise<string | null> {
  const job = await getJobByWorkspace(workspaceId);

  if (!job) {
    return null;
  }

  const spent = await getWorkspaceCostUsd(workspaceId);

  return spent >= job.budgetUsd
    ? `This course reached its model budget ($${spent.toFixed(4)} of $${job.budgetUsd.toFixed(2)}). Raise QA_COURSE_BUDGET_USD to continue.`
    : null;
}

// The share of its model budget a course has spent (1 is all of it). 0 when
// the course has no production job, so no budget applies.
export async function courseBudgetShareUsed(workspaceId: string): Promise<number> {
  const job = await getJobByWorkspace(workspaceId);

  if (!job) {
    return 0;
  }

  const spent = await getWorkspaceCostUsd(workspaceId);

  return job.budgetUsd > 0 ? spent / job.budgetUsd : 1;
}

export async function listProductionJobs(user: CurrentUser): Promise<ProductionJob[]> {
  return listJobs(canReviewTeamWork(user.role) ? undefined : user.id);
}

// Where a course stands, from its durable records: the workspace, its Kyron
// draft, its setup and lesson QA runs, and its model spend.
export function productionStateFor({
  budgetUsd,
  costUsd,
  draftStatus,
  kyronFailedActivities = 0,
  lessonRun,
  setupRun,
  workspace,
}: {
  budgetUsd: number;
  costUsd: number;
  draftStatus: string | null;
  // Activities the last read-only build check found in error.
  kyronFailedActivities?: number;
  lessonRun: StoredQaRun | null;
  setupRun: StoredQaRun | null;
  workspace: DraftWorkspace | null;
}): ProductionState {
  if (!workspace) {
    return state("blocked", "The draft workspace no longer exists.");
  }

  if (costUsd >= budgetUsd) {
    return state("blocked", `Model budget reached ($${costUsd.toFixed(4)} of $${budgetUsd.toFixed(2)}).`, [
      "Raise QA_COURSE_BUDGET_USD or stop this course",
    ]);
  }

  if (!workspace.kyronDraftId) {
    return setupState(setupRun);
  }

  // Once QA read the generated template from Kyron, Kyron's later "error" or
  // "started" is about video rendering, which the lesson run reports.
  const templateChecked = lessonRun?.source === "kyron_mcp";

  const failedInKyron =
    kyronFailedActivities > 0
      ? `Kyron shows errors in ${kyronFailedActivities} ${kyronFailedActivities === 1 ? "activity" : "activities"}`
      : null;

  if (draftStatus === "error" && !templateChecked) {
    return state("blocked", "Kyron reported that generation failed.", [
      failedInKyron ? `${failedInKyron}; open them from the draft page` : "Check the draft in Kyron Studio",
    ]);
  }

  if (draftStatus === "started" && !templateChecked) {
    return failedInKyron
      ? state("generating", `Kyron is generating the lesson. ${failedInKyron}.`, ["Open the failed activities from the draft page"])
      : state("generating", "Kyron is generating the lesson.");
  }

  return lessonState(lessonRun);
}

function setupState(run: StoredQaRun | null): ProductionState {
  if (!run) {
    return state("setup", "Waiting for a course setup.", ["Generate the course setup"]);
  }

  if (run.pendingSteps.length > 0) {
    return state("setup", "Checking and fixing the course setup.", [], stepOf(run));
  }

  switch (run.stage) {
    case "passed":
      return state("setup", "Course setup passed; ready to create the Kyron draft.", ["Create the Kyron draft"]);
    case "escalated":
      return state("setup", "Course setup findings need a decision.", ["Decide the escalated setup findings"]);
    case "blocked":
    case "error":
      return state("blocked", run.stageMessage);
    default:
      return state("setup", run.stageMessage, ["Review the setup findings"]);
  }
}

function lessonState(run: StoredQaRun | null): ProductionState {
  if (!run) {
    return state("generating", LESSON_CHECK_WAITING_MESSAGE);
  }

  if (run.pendingSteps.length > 0) {
    return run.stage === "video" || run.stage === "media_check"
      ? state("video", run.stageMessage, [], stepOf(run))
      : state("lesson_qa", run.stageMessage, [], stepOf(run));
  }

  // A generated Kyron course waits on no human checks or decisions: QA fixes
  // what it can, and its QA record lists what it could not fix.
  const kyronLesson = isKyronLessonRun(run);
  const escalated = run.findings.filter((finding) => finding.status === "escalated").length;
  const humanPending = kyronLesson ? 0 : run.humanChecks.filter((check) => check.status === "pending").length;

  switch (run.stage) {
    case "awaiting_approval":
      return state("approval", run.stageMessage, ["Check the content and scenes, then approve to render video"]);
    case "verified":
      return state(
        "ready",
        kyronLesson ? "Script and video narration checks passed." : "Script, video and human checks passed.",
        ["Publish in Kyron when approved (never automatic)"],
      );
    case "passed":
      return state("review", run.stageMessage, [
        ...(run.media?.status === "checked"
          ? []
          : [
              run.media?.status === "failed"
                ? "The render failed; run QA again and approve a new render"
                : run.renderApproval?.renderingOff
                  ? // Approved while rendering was off: nothing renders on its own, even now that it is on by default.
                    "Approved while video rendering was off: choose Render now on Check content & scenes (rendering must be on)"
                  : "Render and check the video",
            ]),
        ...(humanPending > 0 ? [`Complete ${humanPending} human check(s)`] : []),
      ]);
    case "escalated":
      return state("review", run.stageMessage, kyronLesson ? [] : [`Decide ${escalated} escalated finding(s)`]);
    case "changes_proposed":
      return state("review", run.stageMessage, ["Apply the proposed changes (no write access to this draft)"]);
    case "blocked":
    case "error":
      return state("blocked", publicStageMessage(run));
    default:
      return state("review", run.stageMessage, ["Review the lesson check"]);
  }
}

function state(
  stage: ProductionStage,
  stageMessage: string,
  needs: string[] = [],
  currentStep: ProductionJobStep | null = null,
): ProductionState {
  return { stage, stageMessage, needs, currentStep };
}

// The step a working run is on, with what its wording depends on.
function stepOf(run: StoredQaRun): ProductionJobStep | null {
  const head = run.pendingSteps[0];

  return head
    ? { kind: head.kind, source: run.source, target: run.target, mediaSource: run.media?.source ?? null }
    : null;
}

function courseBudgetUsd(): number {
  const value = Number(process.env.QA_COURSE_BUDGET_USD);

  return Number.isFinite(value) && value > 0 ? value : DEFAULT_COURSE_BUDGET_USD;
}
