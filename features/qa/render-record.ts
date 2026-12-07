import { formatDateTime } from "@/features/qa/labels";
import { type QaRun, type QaRunDetailResponse, type QaVideoFormatResult, VIDEO_FORMAT_LABELS } from "@/types/api";

export type RecordTone = "success" | "info" | "warning" | "error";

export type VideoFormatSummary = {
  tone: RecordTone;
  text: string;
  // Running QA again can apply it: it failed and nothing is approved yet.
  canRetry: boolean;
};

export type RenderStatus = {
  tone: RecordTone;
  label: string;
  message: string | null;
  // The render itself failed: offer the report for Kyron support.
  supportReport: boolean;
};

const FORMAT_PAGES =
  "the template's background page is behind every scene, with an opening page at the start of the course and a closing page at its end";

// What this check did with the CPE or Stevens video format; null when the run
// did not read a generated Kyron course.
export function videoFormatSummary(run: Pick<QaRun, "videoFormat" | "renderApproval">): VideoFormatSummary | null {
  const result: QaVideoFormatResult | null | undefined = run.videoFormat;

  if (!result) {
    return null;
  }

  const label = VIDEO_FORMAT_LABELS[result.format] ?? result.format;

  // The message says where each page is and what this check did with it;
  // runs from before it was kept say it in general.
  if (result.status === "applied" || result.status === "already_applied") {
    return {
      tone: "success",
      text: `${label} video format ${result.status === "applied" ? "applied" : "already in the course"}: ${result.message ?? FORMAT_PAGES}.`,
      canRetry: false,
    };
  }

  // The background is in, but the course has no activity with a lecture
  // video to hold a page: running QA again does not change that.
  if (result.status === "incomplete") {
    return {
      tone: "warning",
      text: `The ${label} video format is only partly in the course: ${result.message ?? "the course has no lecture video to hold the opening and closing pages"}.`,
      canRetry: false,
    };
  }

  // Skipped for a reason running QA again does not change (already rendered,
  // or QA may not change this draft).
  if (result.status === "skipped") {
    return {
      tone: "warning",
      text: `This check did not change the ${label} video format. ${result.message ?? ""}`.trim(),
      canRetry: false,
    };
  }

  return {
    tone: "warning",
    text: `The ${label} video format could not be fully applied: ${result.message ?? "no reason was recorded."}`,
    canRetry: run.renderApproval?.status !== "approved",
  };
}

// The approval, as label and value rows; empty before QA asks for one.
export function approvalRows(run: Pick<QaRun, "renderApproval" | "videoRequests">): Array<{ label: string; value: string }> {
  const approval = run.renderApproval;

  if (!approval) {
    return [];
  }

  return [
    { label: "Requested", value: formatDateTime(approval.requestedAt || null) },
    {
      label: "Decision",
      value:
        approval.status === "approved"
          ? `Approved by ${approval.decidedBy ?? "a person"}, ${formatDateTime(approval.decidedAt)}`
          : "Waiting for the course owner's approval on Check content & scenes",
    },
    { label: "Renders", value: `${run.videoRequests ?? 0} of ${approval.rendersAllowed} used` },
    ...(approval.renderingOff
      ? [{ label: "Rendering", value: "Off when it was approved, so nothing was rendered" }]
      : []),
  ];
}

// Where the render stands, with Kyron's or QA's message when there is one.
export function renderStatus(run: Pick<QaRun, "media" | "renderApproval" | "stage" | "stageMessage" | "videoRequests">): RenderStatus {
  const media = run.media;
  const approval = run.renderApproval;

  if (media?.status === "checked") {
    return { tone: "success", label: "Rendered; the narration was checked.", message: media.message, supportReport: false };
  }

  if (media?.status === "failed") {
    return {
      tone: "error",
      label: "The render or its narration check failed.",
      message: media.message ?? run.stageMessage,
      supportReport: true,
    };
  }

  if (media?.status === "pending") {
    return { tone: "info", label: "Rendered; the narration check is pending.", message: media.message, supportReport: false };
  }

  if (approval?.status !== "approved") {
    return { tone: "info", label: "Not rendered: nothing renders before the course is approved.", message: null, supportReport: false };
  }

  if (approval.renderingOff) {
    return { tone: "warning", label: "Not rendered: video rendering was off when the course was approved.", message: null, supportReport: false };
  }

  if (run.stage === "blocked" || run.stage === "error") {
    return { tone: "error", label: "The render did not finish.", message: run.stageMessage, supportReport: false };
  }

  return (run.videoRequests ?? 0) > 0
    ? { tone: "info", label: "Kyron is rendering the videos.", message: run.stageMessage, supportReport: false }
    : { tone: "info", label: "Approved; the render has not been requested yet.", message: run.stageMessage, supportReport: false };
}

// A failed render that may be Kyron's own problem: a report to send to Kyron
// support, from what the app recorded. No signed links are included.
export function supportReportText(detail: Pick<QaRunDetailResponse, "lesson" | "run">): string {
  const run = detail.run;

  return [
    `Kyron draft ${detail.lesson.kyronLessonId ?? "unknown"}: the lesson videos failed to render.`,
    `What the app saw: ${run.media?.message ?? run.stageMessage}`,
    `Render approved ${formatDateTime(run.renderApproval?.decidedAt ?? null)}; QA run ${run.id}.`,
  ].join("\n");
}
