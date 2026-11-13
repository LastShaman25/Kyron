import "server-only";

import { getDraftWorkspaceById } from "@/server/drafts/workspaces/repository";
import { resolveContentSource } from "@/server/qa/content-sources";
import { applyKyronVideoFormat } from "@/server/qa/kyron-lesson";
import { listRuns } from "@/server/qa/repository";
import type { QaLesson, QaVideoFormatResult, VideoFormat } from "@/types/api";
import { VIDEO_FORMAT_LABELS } from "@/types/api";

import { readFormatPage, renderFormatCard } from "./cards";
import { VIDEO_FORMAT_SPECS } from "./formats";

// Applies the draft's chosen video format in Kyron before QA reads the
// generated template, so QA and the person review it as it will look. Never
// throws: a problem is reported on the run and QA goes on. Not applied once
// videos were rendered, because a new background makes Kyron re-render them.
export async function applyVideoFormatForLesson(lesson: QaLesson): Promise<QaVideoFormatResult | null> {
  if (!lesson.workspaceId || !lesson.kyronLessonId) {
    return null;
  }

  const workspace = await getDraftWorkspaceById(lesson.workspaceId, lesson.ownerId).catch(() => null);

  if (!workspace) {
    return null;
  }

  const format = workspace.videoFormat;
  const result = (status: QaVideoFormatResult["status"], message: string | null): QaVideoFormatResult => ({
    format,
    status,
    message,
    at: new Date().toISOString(),
  });

  try {
    // Any earlier check of this draft that rendered, or whose approval
    // started a render (an approval made while rendering was off did not).
    const runs = await listRuns({ workspaceId: workspace.id, target: "lesson" });
    const rendered = runs.some(
      (run) =>
        (run.videoRequests ?? 0) > 0 ||
        (run.renderApproval?.status === "approved" && !run.renderApproval.renderingOff),
    );

    if (rendered) {
      return result(
        "skipped",
        "The videos were already rendered, so the format was not changed: a new background makes Kyron re-render every video.",
      );
    }

    const source = await resolveContentSource("kyron_mcp", lesson);

    if (!source.writable) {
      return result(
        "skipped",
        source.writeBlockedBy === "kyron_access"
          ? "The Kyron connection has no write permission, so the format was not applied. The admin can reconnect Kyron on the Kyron page."
          : "QA may not change this Kyron draft (QA_KYRON_WRITES), so the format was not applied.",
      );
    }

    const spec = VIDEO_FORMAT_SPECS[format];
    const outcome = await applyKyronVideoFormat(lesson.kyronLessonId, {
      primaryColor: spec.primaryColor,
      textColor: spec.textColor,
      background: await readFormatPage(format, "background"),
      opening: await renderFormatCard(format, "beginning", workspace.name),
      closing: await renderFormatCard(format, "ending", workspace.name),
      openingNarration: `Welcome to ${workspace.name.trim() || "this course"}.`,
      closingNarration: "Thank you for watching.",
    });

    return result(outcome, null);
  } catch (error) {
    return result("failed", error instanceof Error ? error.message : "The format could not be applied.");
  }
}

export function describeFormatResult(result: QaVideoFormatResult): { level: "info" | "warn"; message: string } {
  const label = VIDEO_FORMAT_LABELS[result.format as VideoFormat] ?? result.format;

  switch (result.status) {
    case "applied":
      return {
        level: "info",
        message: `Applied the ${label} video format: the template's background page behind every scene, an opening page and a closing page.`,
      };
    case "already_applied":
      return { level: "info", message: `The ${label} video format was already applied.` };
    case "skipped":
      return { level: "warn", message: `The ${label} video format was not applied: ${result.message}` };
    case "failed":
      return { level: "warn", message: `The ${label} video format could not be applied: ${result.message}` };
  }
}
