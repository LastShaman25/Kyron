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

// The run stopped because the Kyron sign-in was missing or no longer worked:
// its message says so, and finalStageMessage adds what happens next.
export function stoppedForKyronSignIn(detail: Pick<QaRunDetailResponse, "run" | "pendingStepCount">): boolean {
  return detail.run.stopCause === "kyron_sign_in" && detail.pendingStepCount === 0;
}

// While Kyron starts a check stopped for the Kyron sign-in again by itself,
// or has just done so, an open page looks for the new check now and then.
export function awaitsKyronRestart(detail: Pick<QaRunDetailResponse, "run" | "pendingStepCount" | "kyronRestart">): boolean {
  return stoppedForKyronSignIn(detail) && (detail.kyronRestart === "starting" || detail.kyronRestart === "replaced");
}

type CardDetail = Pick<
  QaRunDetailResponse,
  "run" | "pendingStepCount" | "contentWritable" | "writeBlockedBy" | "videoBlockedBy" | "videoRenderingOn"
>;

// The approval card's line under its title: what approving does, and when
// nothing renders, why. Only while there is or will be something to approve:
// an approved course explains itself (approved by whom, rendered or why not).
export function approvalHeader(detail: CardDetail): string | null {
  const view = approvalView(detail);

  if (view !== "pending" && view !== "working") {
    return null;
  }

  return approvalEffect(detail.videoRenderingOn, approvalNeedsKyron(detail) ? "kyron_not_connected" : detail.videoBlockedBy);
}

// Why QA cannot write to the course, unless that is already said: by a stop
// for the Kyron sign-in (its own message), or by the header saying Kyron is
// not connected.
export function writeNoticeFor(detail: CardDetail): string | null {
  const view = approvalView(detail);

  if (
    detail.contentWritable ||
    view === "approved" ||
    stoppedForKyronSignIn(detail) ||
    (approvalNeedsKyron(detail) && approvalHeader(detail) !== null)
  ) {
    return null;
  }

  return writeBlockedNotice(detail.writeBlockedBy);
}

// Approving reads the course from Kyron first, so it cannot work while Kyron
// is not connected.
export function approvalNeedsKyron(detail: Pick<QaRunDetailResponse, "writeBlockedBy" | "videoBlockedBy">): boolean {
  return detail.writeBlockedBy === "kyron_not_connected" || detail.videoBlockedBy === "kyron_not_connected";
}

// What approving does on this site, said before the person approves; when
// nothing renders, why (videoBlockedBy).
export function approvalEffect(videoRenderingOn: boolean, cause: QaKyronBlock | null = null): string {
  if (videoRenderingOn) {
    return "Approving renders the videos in Kyron and uses Kyron credits.";
  }

  switch (cause) {
    case "kyron_not_connected":
      return "Kyron is not connected, so the course cannot be approved until the admin connects it on the Kyron page.";
    case "kyron_access":
      return "The Kyron connection has no write permission, so approving records your approval and renders nothing.";
    default:
      return "Video rendering is off on this site, so approving records your approval and renders nothing.";
  }
}

// Why QA could not apply its fixes, so the admin goes to the right fix: a
// site switch, connecting Kyron, or reconnecting it with write permission.
export function writeBlockedNotice(cause: QaKyronBlock | null): string {
  switch (cause) {
    case "kyron_not_connected":
      return "Kyron is not connected, so QA cannot read or fix this course now. The admin connects Kyron on the Kyron page.";
    case "kyron_access":
      return "QA cannot write to this course: the Kyron connection has no write permission, so QA could not apply its fixes; the QA record lists them. The admin can reconnect Kyron on the Kyron page.";
    default:
      return `QA cannot write to this course${cause ? ` on this site (${cause})` : ""}, so it could not apply its fixes; the QA record lists them.`;
  }
}

// Why an approved course was not rendered, and what lets it render.
export function renderingOffNotice(cause: QaKyronBlock | null): string {
  switch (cause) {
    case "kyron_not_connected":
      return "Video rendering is off: Kyron is not connected, so nothing was rendered. Once the admin connects Kyron on the Kyron page, you can render the videos from here.";
    case "kyron_access":
      return "Video rendering is off: the Kyron connection has no write permission, so nothing was rendered. Once the admin reconnects Kyron on the Kyron page, you can render the videos from here.";
    default:
      return `Video rendering is off on this site${cause ? ` (${cause})` : ""}, so nothing was rendered. Once the admin turns it on, you can render the videos from here.`;
  }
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
