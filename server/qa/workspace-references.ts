import "server-only";

import { listWorkspaceSourceFiles } from "@/server/drafts/workspace-source-files/repository";
import { getSourceFilesByIds } from "@/server/source-files/repository";
import type { QaReference } from "@/types/api";

import { referenceKind, WORKSPACE_SOURCE_TITLE } from "./reference-kinds";

// The workspace's own inputs are the approved references for its QA: the
// pasted source text plus the extracted text of every linked source file.
// Uses owner-scoped repositories so the worker can call it without a session.
export async function loadWorkspaceReferences({
  ownerId,
  sourceText,
  workspaceId,
}: {
  ownerId: string;
  sourceText: string;
  workspaceId: string;
}): Promise<QaReference[]> {
  const links = await listWorkspaceSourceFiles(workspaceId, ownerId);
  const files = await getSourceFilesByIds([...new Set(links.map((link) => link.id))], ownerId);
  const fileReferences: QaReference[] = files.flatMap((file) =>
    file.extractedText?.trim()
      ? [{ title: file.originalName, text: file.extractedText, kind: "material" as const }]
      : [],
  );

  // A short prompt with no file is a request (topic and audience), not a
  // source to check claims against; see reference-kinds.ts.
  return [
    ...(sourceText.trim()
      ? [{ title: WORKSPACE_SOURCE_TITLE, text: sourceText, kind: referenceKind(sourceText, fileReferences.length) }]
      : []),
    ...fileReferences,
  ];
}
