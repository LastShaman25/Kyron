import { ACTIVE_STAGES } from "@/features/qa/labels";
import { finishedRender } from "@/lib/rendered-videos";
import {
  draftWorkLocation,
  qaRunLocation,
  qaStepLocation,
  type WorkLocationInfo,
} from "@/lib/work-location";
import type { DraftStatus, DraftWorkspace, QaRun } from "@/types/api";

export type CourseStepState = "done" | "current" | "upcoming" | "attention";

// What the steps read from the lesson check. The source and current step say
// where QA is working, and with the render's result whether the videos are
// shown; pages that don't have them still get the steps.
export type StepLessonRun = Pick<QaRun, "stage" | "renderApproval" | "media"> &
  Partial<Pick<QaRun, "source" | "target" | "currentStep" | "renderOutcome" | "videoRequests">>;

export type CourseStep = {
  key: "prompt" | "plan" | "build" | "check" | "video";
  label: string;
  state: CourseStepState;
  detail: string;
  href: string;
  // Where the current step's work is happening; null for other steps.
  where: WorkLocationInfo | null;
};

// Work this page is doing that the stored records don't show yet.
export type CourseStepActivity = {
  planDrafting?: boolean;
  // The setup check is still checking or fixing the drafted plan.
  setupChecking?: boolean;
  submitting?: boolean;
};

const YOUR_TURN = (note: string): WorkLocationInfo => ({ place: "person", note });

// Where a course stands in the flow: upload and prompt → plan → Kyron builds
// the course and QA checks its content and scene setup → the person checks
// the content and scenes and approves → video. The lesson run is optional:
// undefined until a page has loaded it.
export function courseSteps({
  activity = {},
  draftStatus,
  lessonRun,
  workspace,
}: {
  activity?: CourseStepActivity;
  draftStatus: DraftStatus | null;
  // undefined: not loaded (yet) on this page; null: no run yet.
  lessonRun: StepLessonRun | null | undefined;
  workspace: Pick<DraftWorkspace, "id" | "sourceText" | "courseSetupCalibration" | "kyronDraftId">;
}): CourseStep[] {
  const editor = `/drafts/${workspace.id}`;
  const review = `/drafts/${workspace.id}/review`;
  const prompted = Boolean(workspace.sourceText.trim()) || workspace.courseSetupCalibration !== null;
  const submitted = workspace.kyronDraftId !== null;
  const generated = draftStatus === "done";
  const approval = lessonRun?.renderApproval ?? null;
  const approved = approval?.status === "approved";
  const qaStopped = lessonRun?.stage === "blocked" || lessonRun?.stage === "error";
  const renderFailed = lessonRun?.media?.status === "failed" || (approved && qaStopped);
  const outcome = lessonRun?.renderOutcome ?? null;
  // Done only once QA is done too: after the narration check it may fix the
  // script and render once more.
  const videosReady =
    lessonRun?.media?.status === "checked" && !renderFailed && !ACTIVE_STAGES.has(lessonRun.stage);
  const rendered =
    lessonRun?.source !== undefined &&
    lessonRun.target !== undefined &&
    finishedRender({
      source: lessonRun.source,
      target: lessonRun.target,
      renderApproval: lessonRun.renderApproval,
      renderOutcome: outcome,
      media: lessonRun.media,
      videoRequests: lessonRun.videoRequests,
      currentStep: lessonRun.currentStep,
    }) !== null;
  const build = buildStep({ approval, draftStatus, generated, lessonRun, qaStopped, submitted });
  const promptState: CourseStepState = prompted || submitted ? "done" : "current";
  const planState: CourseStepState = submitted ? "done" : prompted ? "current" : "upcoming";
  const checkState: CourseStepState = approved ? "done" : build.state === "done" ? "current" : "upcoming";
  const videoState: CourseStepState = !approved
    ? "upcoming"
    : approval?.renderingOff || renderFailed
      ? "attention"
      : videosReady
        ? "done"
        : "current";

  return [
    {
      key: "prompt",
      label: "Upload & prompt",
      state: promptState,
      detail: prompted || submitted ? "Source and prompt added" : "Add a file and a prompt",
      href: editor,
      where: promptState === "current" ? YOUR_TURN("add a file and a prompt") : null,
    },
    {
      key: "plan",
      label: "Plan",
      state: planState,
      detail: submitted ? "Plan sent to Kyron" : "Outcome, audience and length",
      href: editor,
      where:
        planState !== "current"
          ? null
          : activity.submitting
            ? draftWorkLocation("submitting")
            : activity.planDrafting
              ? draftWorkLocation("drafting_plan")
              : activity.setupChecking
                ? draftWorkLocation("checking_plan")
                : YOUR_TURN("review the plan, then create the draft"),
    },
    {
      key: "build",
      label: "Build & QA check",
      ...build,
      href: submitted ? review : editor,
      where: build.state === "current" ? buildLocation({ approval, generated, lessonRun }) : null,
    },
    {
      key: "check",
      label: "Check content & scenes",
      state: checkState,
      where: checkState === "current" ? YOUR_TURN("check the content and scenes, then approve") : null,
      detail: approved
        ? "Approved"
        : build.state !== "done"
          ? "Check each scene, then approve"
          : lessonRun === undefined
            ? "Open it to check the content and scenes"
            : "Ready: check the content and scenes",
      href: review,
    },
    {
      key: "video",
      label: "Render video",
      state: videoState,
      where: videoState === "current" ? videoLocation(lessonRun) : null,
      detail: !approved
        ? "Renders after your approval"
        : approval?.renderingOff
          ? // Rendering may be on by now; such a course renders only when a person asks.
            "Approved while rendering was off"
          : renderFailed
            ? renderFailedDetail(outcome?.status ?? null, lessonRun?.media?.status === "failed")
            : videosReady
              ? "Videos ready"
              : rendered
                ? "Rendered; QA is checking the narration"
                : "Rendering in Kyron",
      href: review,
    },
  ];
}

// checkFailed: the narration check could not finish.
function renderFailedDetail(status: NonNullable<QaRun["renderOutcome"]>["status"] | null, checkFailed: boolean): string {
  switch (status) {
    case "failed":
      return "Kyron could not render every video";
    case "not_sent":
      return "The render request failed";
    // The render finished; then its captions could not be read, or QA
    // stopped (for example before a re-render).
    case "done":
      return checkFailed ? "Rendered; QA could not check the narration" : "QA stopped after the render";
    default:
      return "The render did not finish";
  }
}

// While step 3 is current: Kyron while it builds, then Course Studio while QA
// starts and checks.
function buildLocation({
  approval,
  generated,
  lessonRun,
}: {
  approval: QaRun["renderApproval"] | null;
  generated: boolean;
  lessonRun: StepLessonRun | null | undefined;
}): WorkLocationInfo {
  if (!generated && !approval) {
    return draftWorkLocation("building");
  }

  if (!lessonRun) {
    return draftWorkLocation("starting_qa");
  }

  return (
    (lessonRun.source ? qaRunLocation({ ...lessonRun, source: lessonRun.source }) : null) ?? {
      place: "studio",
      note: "checking the content and scene setup",
    }
  );
}

// While step 5 is current: Kyron renders; Course Studio asks for the render
// and checks the narration afterwards.
function videoLocation(lessonRun: StepLessonRun | null | undefined): WorkLocationInfo {
  return lessonRun?.currentStep && lessonRun.source
    ? qaStepLocation(lessonRun.currentStep, { ...lessonRun, source: lessonRun.source })
    : { place: "kyron", note: "rendering the videos" };
}

// Step 3: Kyron builds the course, then QA checks its content and scene setup
// and fixes what it can. Done once QA has finished and the approval is open,
// or given. A pending approval alone is not enough: QA can still be working
// (a person accepted a fix) or have stopped since it was requested.
function buildStep({
  approval,
  draftStatus,
  generated,
  lessonRun,
  qaStopped,
  submitted,
}: {
  approval: QaRun["renderApproval"] | null;
  draftStatus: DraftStatus | null;
  generated: boolean;
  lessonRun: StepLessonRun | null | undefined;
  qaStopped: boolean;
  submitted: boolean;
}): Pick<CourseStep, "state" | "detail"> {
  if (!submitted) {
    return { state: "upcoming", detail: "Kyron builds it; QA checks the scene setup" };
  }

  if (approval?.status === "approved") {
    return { state: "done", detail: "QA checked the content and scenes" };
  }

  // Once QA has checked the course (an approval was requested), Kyron's own
  // video errors no longer mean the build failed.
  if (draftStatus === "error" && !approval) {
    return { state: "attention", detail: "Kyron could not build it" };
  }

  if (!generated && !approval) {
    return { state: "current", detail: "Kyron is building the course" };
  }

  if (lessonRun === undefined) {
    return { state: "done", detail: "Built by Kyron" };
  }

  if (qaStopped) {
    return { state: "attention", detail: "QA stopped; open it to see why" };
  }

  if (!lessonRun || ACTIVE_STAGES.has(lessonRun.stage)) {
    return { state: "current", detail: lessonRun ? "QA is checking the content and scene setup" : "Waiting for QA to start" };
  }

  return { state: "done", detail: "QA checked the content and scenes" };
}
