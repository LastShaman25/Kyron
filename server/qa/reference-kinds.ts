import type { QaReference } from "@/types/api";

// A course made from a one-line prompt and no source file has no source
// material: the prompt says what to teach and to whom, nothing more. Checking
// claims against it flags every real sentence as unsupported, and fixing those
// findings deletes the teaching (Dec 2026). Pure, so evaluators and tests share it.

// Pasted text shorter than this, with no file, is a request.
export const REQUEST_MAX_CHARS = 1_000;

// The title loadWorkspaceReferences gives the workspace's own source text.
export const WORKSPACE_SOURCE_TITLE = "Workspace source text";

export function referenceKind(text: string, fileCount: number): "request" | "material" {
  return fileCount === 0 && text.trim().length < REQUEST_MAX_CHARS ? "request" : "material";
}

// Whether the only "sources" are a request. Snapshots saved before kinds were
// recorded are judged the same way from their one workspace text.
export function isRequestOnly(references: readonly QaReference[]): boolean {
  if (references.length === 0) {
    return false;
  }

  if (references.some((reference) => reference.kind !== undefined)) {
    return references.every((reference) => reference.kind === "request");
  }

  return (
    references.length === 1 &&
    references[0].title === WORKSPACE_SOURCE_TITLE &&
    referenceKind(references[0].text, 0) === "request"
  );
}
