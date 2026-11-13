import { ACTIVE_STAGES } from "@/features/qa/labels";
import type { DraftStatus, DraftWorkspace, QaRun } from "@/types/api";

export type CourseStepState = "done" | "current" | "upcoming" | "attention";

// What the steps read from the lesson check.
export type StepLessonRun = Pick<QaRun, "stage" | "renderApproval" | "media">;

export type CourseStep = {
  key: "prompt" | "plan" | "build" | "check" | "video";
  label: string;
  state: CourseStepState;
  detail: string;
  href: string;
};

// Where a course stands in the flow: upload and prompt → plan → Kyron builds
// the course and QA checks its content and scene setup → the person checks
// the content and scenes and approves → video. The lesson run is optional:
// undefined until a page has loaded it.
export function courseSteps({
  draftStatus,
  lessonRun,
  workspace,
}: {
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
  const build = buildStep({ approval, draftStatus, generated, lessonRun, qaStopped, submitted });

  return [
    {
      key: "prompt",
      label: "Upload & prompt",
      state: prompted || submitted ? "done" : "current",
      detail: prompted || submitted ? "Source and prompt added" : "Add a file and a prompt",
      href: editor,
    },
    {
      key: "plan",
      label: "Plan",
      state: submitted ? "done" : prompted ? "current" : "upcoming",
      detail: submitted ? "Plan sent to Kyron" : "Outcome, audience and length",
      href: editor,
    },
    {
      key: "build",
      label: "Build & QA check",
      ...build,
      href: submitted ? review : editor,
    },
    {
      key: "check",
      label: "Check content & scenes",
      state: approved ? "done" : build.state === "done" ? "current" : "upcoming",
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
      state: !approved
        ? "upcoming"
        : approval?.renderingOff || renderFailed
          ? "attention"
          : lessonRun?.media?.status === "checked"
            ? "done"
            : "current",
      detail: !approved
        ? "Renders after your approval"
        : approval?.renderingOff
          ? // Rendering may be on by now; such a course renders only when a person asks.
            "Approved while rendering was off"
          : renderFailed
            ? "The render did not finish"
            : lessonRun?.media?.status === "checked"
              ? "Rendered and checked"
              : "Rendering in Kyron",
      href: review,
    },
  ];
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
