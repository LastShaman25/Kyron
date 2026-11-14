import type { DisplayDraftStatus } from "@/features/drafts/shared/status";
import type { BatchWorkspaceStatus } from "@/types/api";

// Where a draft opens: its plan (steps 1–2, and the build report while Kyron
// builds), or "Check content & scenes" once the course is built.

export function planHref(workspaceId: string): string {
  return `/drafts/${encodeURIComponent(workspaceId)}`;
}

export function checkHref(workspaceId: string): string {
  return `/drafts/${encodeURIComponent(workspaceId)}/review`;
}

// "View details": a built course opens straight on Check content & scenes.
// A draft Kyron is still building, or could not build, opens its plan, which
// has the build report and "Start the QA check".
export function draftDetailsHref(
  workspace: { id: string; kyronDraftId: number | null },
  built: boolean,
): string {
  return built && workspace.kyronDraftId !== null ? checkHref(workspace.id) : planHref(workspace.id);
}

// The drafts list: only a "complete" draft is a built course.
export function recordDetailsHref(record: {
  status: DisplayDraftStatus;
  workspace: { id: string; kyronDraftId: number | null };
}): string {
  return draftDetailsHref(record.workspace, record.status === "complete");
}

// The batch list: only a "complete" item is a built course.
export function batchItemDetailsHref(item: {
  id: string;
  kyronDraftId: number | null;
  status: BatchWorkspaceStatus;
}): string {
  return draftDetailsHref(item, item.status === "complete");
}
