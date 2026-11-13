import type { QaKyronBlock, QaRunDetailResponse } from "@/types/api";

// What the "Check content & scenes" page shows about the approval, worked
// out from the polled run detail without React, so it can be tested.

export type ApprovalView = "working" | "pending" | "approved" | "none";

// working: QA is still checking or fixing the course (before an approval);
// pending: the course waits for the person; none: QA stopped without asking.
export function approvalView(detail: Pick<QaRunDetailResponse, "run" | "pendingStepCount">): ApprovalView {
  const approval = detail.run.renderApproval ?? null;

  if (approval?.status === "approved") {
    return "approved";
  }

  if (detail.pendingStepCount > 0) {
    return "working";
  }

  return approval?.status === "pending" ? "pending" : "none";
}

// The course is shown once QA has asked for an approval and is not working
// on it again: a pending approval while QA works may be replaced by a newer one.
export function showsCourse(detail: Pick<QaRunDetailResponse, "run" | "pendingStepCount">): boolean {
  const view = approvalView(detail);

  return view === "pending" || view === "approved";
}

// What approving does on this site, said before the person approves.
export function approvalEffect(videoRenderingOn: boolean): string {
  return videoRenderingOn
    ? "Approving renders the videos in Kyron and uses Kyron credits."
    : "Video rendering is off on this site, so approving records your approval and renders nothing.";
}

// Why QA could not apply its fixes, so the admin goes to the right fix: a
// site switch, or reconnecting Kyron.
export function writeBlockedNotice(cause: QaKyronBlock | null): string {
  return cause === "kyron_access"
    ? "QA cannot write to this course: the Kyron connection has no write permission, so QA could not apply its fixes; the QA record lists them. The admin can reconnect Kyron on the Kyron page."
    : `QA cannot write to this course${cause ? ` on this site (${cause})` : ""}, so it could not apply its fixes; the QA record lists them.`;
}

// Why an approved course was not rendered, and what lets it render.
export function renderingOffNotice(cause: QaKyronBlock | null): string {
  return cause === "kyron_access"
    ? "Video rendering is off: the Kyron connection has no write permission, so nothing was rendered. Once the admin reconnects Kyron on the Kyron page, you can render the videos from here."
    : `Video rendering is off on this site${cause ? ` (${cause})` : ""}, so nothing was rendered. Once the admin turns it on, you can render the videos from here.`;
}

// A course approved while rendering was off is not rendered on its own once
// rendering is on (it uses credits): the person renders it with one click.
export function canRenderNow(detail: Pick<QaRunDetailResponse, "run" | "videoRenderingOn">): boolean {
  const approval = detail.run.renderApproval ?? null;

  return approval?.status === "approved" && approval.renderingOff === true && !detail.run.media && detail.videoRenderingOn;
}

// QA moved the run to a newer copy of the course after it was approved (for
// example a narration fix after the render).
export function changedAfterApproval(detail: Pick<QaRunDetailResponse, "run">): boolean {
  const approval = detail.run.renderApproval ?? null;

  return (
    approval?.status === "approved" &&
    approval.snapshotId !== null &&
    detail.run.snapshotId !== null &&
    detail.run.snapshotId !== approval.snapshotId
  );
}
