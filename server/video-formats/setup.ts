import "server-only";

import { getDraftWorkspaceById } from "@/server/drafts/workspaces/repository";
import {
  applyKyronVideoFormat,
  type FormatPageOutcome,
  type KyronFormatOutcome,
  type KyronFormatSetup,
} from "@/server/qa/kyron-lesson";
import type { QaLesson, VideoFormat } from "@/types/api";

import { readFormatPage, renderFormatCard } from "./cards";
import { VIDEO_FORMAT_SPECS } from "./formats";

// What the template writes in Kyron for one course: its colors, and its pages,
// drawn only when a write needs them.
export function formatSetupFor(format: VideoFormat, courseName: string): KyronFormatSetup {
  const spec = VIDEO_FORMAT_SPECS[format];

  return {
    primaryColor: spec.primaryColor,
    textColor: spec.textColor,
    background: () => readFormatPage(format, "background"),
    opening: () => renderFormatCard(format, "beginning", courseName),
    closing: () => renderFormatCard(format, "ending", courseName),
    logo: () => readFormatPage(format, "logo"),
    openingNarration: `Welcome to ${courseName.trim() || "this course"}.`,
    closingNarration: "Thank you for watching.",
  };
}

// Just before a render: the template's pages go back to their full-frame
// setup and picture if they lost them. Nothing is added and the theme is never
// changed here: the person approved the course as it is. Throws on a Kyron
// problem, so the render step tries again. Returns what to note on the run.
export async function repairFormatPagesForRender(lesson: QaLesson): Promise<RenderNote[]> {
  if (!lesson.workspaceId || !lesson.kyronLessonId) {
    return [];
  }

  const workspace = await getDraftWorkspaceById(lesson.workspaceId, lesson.ownerId);

  if (!workspace) {
    return [];
  }

  const outcome = await applyKyronVideoFormat(lesson.kyronLessonId, formatSetupFor(workspace.videoFormat, workspace.name), {
    mayChangeTheme: false,
    mayAddPages: false,
  });

  return renderNotes(outcome);
}

export type RenderNote = { level: "info" | "warn"; message: string };

export function renderNotes(outcome: KyronFormatOutcome): RenderNote[] {
  if (outcome.theme === "not_applied") {
    return [];
  }

  return (["opening", "closing"] as const).flatMap((page): RenderNote[] => {
    const result = outcome[page];

    switch (result.status) {
      case "repaired":
        return [
          {
            level: "info",
            message: `Before rendering, QA repaired the template's ${page} page${inActivity(result)} (Full Image layout, with its picture).`,
          },
        ];
      case "missing":
        return [
          {
            level: "warn",
            message: `The template's ${page} page is not in the course${result.activityName ? ` (it belongs in "${result.activityName}")` : ""}. The course was approved without it, so the render goes ahead; run QA again before the next render to add it.`,
          },
        ];
      case "no_place":
        return [
          {
            level: "warn",
            message: `The template's ${page} page has no place in this course: it has no activity with a lecture video.`,
          },
        ];
      default:
        return [];
    }
  });
}

// What a check's template step did with each page, in words.
export function describePages(outcome: KyronFormatOutcome): string[] {
  return (["opening", "closing"] as const).map((page) => describePage(page, outcome[page]));
}

function describePage(page: "opening" | "closing", result: FormatPageOutcome): string {
  const missingHome = page === "opening" ? "this course has no Introduction" : "this course has no Conclusion";
  const fallback = result.fallback ? ` (${missingHome})` : "";

  switch (result.status) {
    case "added":
      return `${page} page added at the ${page === "opening" ? "start" : "end"} of "${result.activityName}"${fallback}`;
    case "repaired":
      return `${page} page${inActivity(result)} repaired (Full Image layout, with its picture)`;
    case "ok":
      return `${page} page${inActivity(result)}`;
    case "no_place":
      return `no ${page} page: the course has no activity with a lecture video to hold it`;
    case "missing":
      return `no ${page} page`;
  }
}

function inActivity(result: FormatPageOutcome): string {
  return result.activityName ? ` in "${result.activityName}"` : "";
}
