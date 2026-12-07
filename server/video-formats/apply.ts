import "server-only";

import { getDraftWorkspaceById } from "@/server/drafts/workspaces/repository";
import { resolveContentSource } from "@/server/qa/content-sources";
import { applyKyronVideoFormat, type KyronFormatOutcome } from "@/server/qa/kyron-lesson";
import { listRuns } from "@/server/qa/repository";
import { courseWasRendered } from "@/server/qa/run-records";
import { describeTemplateSettings } from "@/server/qa/scene-layouts";
import type { QaLesson, QaVideoFormatResult, VideoFormat } from "@/types/api";
import { VIDEO_FORMAT_LABELS } from "@/types/api";

import { describePages, formatSetupFor } from "./setup";

// Applies the draft's chosen video format in Kyron before QA reads the
// generated template, so QA and the person review it as it will look. Never
// throws: a problem is reported on the run and QA goes on. The lesson's
// template settings (background, doodle texture, logo) and the scenes that
// hid the template change only before any render, because a new background
// makes Kyron re-render every video; the opening and closing pages are added
// and repaired every time, since the next approved render redraws every video
// anyway.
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
    const rendered = courseWasRendered(await listRuns({ workspaceId: workspace.id, target: "lesson" }));
    const source = await resolveContentSource("kyron_mcp", lesson);

    if (!source.writable) {
      return result(
        "skipped",
        source.writeBlockedBy === "kyron_not_connected"
          ? "Kyron is not connected, so the format was not applied. The admin connects Kyron on the Kyron page."
          : source.writeBlockedBy === "kyron_access"
            ? "The Kyron connection has no write permission, so the format was not applied. The admin can reconnect Kyron on the Kyron page."
            : "QA may not change this Kyron draft (QA_KYRON_WRITES), so the format was not applied.",
      );
    }

    const outcome = await applyKyronVideoFormat(lesson.kyronLessonId, formatSetupFor(format, workspace.name), {
      mayChangeTheme: !rendered,
      mayAddPages: true,
    });

    return result(...formatStatus(outcome));
  } catch (error) {
    return result("failed", error instanceof Error ? error.message : "The format could not be applied.");
  }
}

// The run's format status, and what is in the course in words.
export function formatStatus(outcome: KyronFormatOutcome): [QaVideoFormatResult["status"], string | null] {
  if (outcome.theme === "not_applied") {
    return [
      "skipped",
      "The videos were already rendered without it, so the format was not applied: a new background makes Kyron re-render every video.",
    ];
  }

  const pages = [outcome.opening, outcome.closing];
  const details = [
    outcome.theme === "applied" ? "background page added behind every scene" : "background page behind every scene",
    ...describeTemplateSettings(outcome.settings, outcome.theme === "applied"),
    ...(outcome.scenesMoved > 0
      ? [
          `${outcome.scenesMoved} full-image scene${outcome.scenesMoved === 1 ? "" : "s"} moved to Image Left, so the template shows behind ${outcome.scenesMoved === 1 ? "it" : "them"}`,
        ]
      : []),
    ...describePages(outcome),
  ].join("; ");

  if (pages.some((page) => page.status === "no_place" || page.status === "missing")) {
    return ["incomplete", details];
  }

  const changed =
    outcome.theme === "applied" ||
    outcome.settings.length > 0 ||
    outcome.scenesMoved > 0 ||
    pages.some((page) => page.status === "added" || page.status === "repaired");

  return [changed ? "applied" : "already_applied", details];
}

export function describeFormatResult(result: QaVideoFormatResult): { level: "info" | "warn"; message: string } {
  const label = VIDEO_FORMAT_LABELS[result.format as VideoFormat] ?? result.format;
  const details = result.message ? `: ${result.message}.` : ".";

  switch (result.status) {
    case "applied":
      return { level: "info", message: `Applied the ${label} video format${details}` };
    case "already_applied":
      return { level: "info", message: `The ${label} video format was already in the course${details}` };
    case "incomplete":
      return { level: "warn", message: `The ${label} video format is only partly in the course${details}` };
    case "skipped":
      return { level: "warn", message: `The ${label} video format was not applied: ${result.message}` };
    case "failed":
      return { level: "warn", message: `The ${label} video format could not be applied: ${result.message}` };
  }
}
