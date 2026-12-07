import type { KyronToolQaUse } from "@/types/api";

// The read-only Kyron tools the QA harness calls to read a lesson.
export const QA_READ_TOOLS: ReadonlySet<string> = new Set([
  "get_lesson_collection",
  "get_lesson",
  "list_lesson_sections",
  "list_lesson_activities",
  "get_lesson_activity",
  "list_vocabulary_items",
  "get_lesson_lock_version",
  "validate_lesson",
  // The layouts the lesson's theme can draw (names only are kept).
  "list_scene_layout_previews",
]);

// The only Kyron tools that change content which QA may call.
// create_direct_upload only stores a file (the video format's pages) for a
// later update to point at.
export const QA_WRITE_TOOLS: ReadonlySet<string> = new Set([
  "update_lesson_activity",
  "update_lesson",
  "update_lesson_section",
  "update_vocabulary_item",
  "create_direct_upload",
]);

// Renders video for the lesson; used only after its script passes QA.
export const QA_RENDER_TOOL = "regenerate_all_lesson_videos";

// Kyron's update tools take "generate_*" flags that render or regenerate
// media and spend credits. QA never sends them; rendering is the approved
// render's job, the last step.
export function containsGenerateFlag(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some(containsGenerateFlag);
  }

  if (value !== null && typeof value === "object") {
    return Object.entries(value).some(([key, inner]) => key.startsWith("generate_") || containsGenerateFlag(inner));
  }

  return false;
}

// Read-only tools that answered "Access forbidden" for this account, even
// with write permission (checked November 2, 2026).
const FORBIDDEN_TOOLS: ReadonlySet<string> = new Set(["get_lesson_segment", "get_lesson_segment_transcript"]);

export function qaUseFor(name: string): KyronToolQaUse | null {
  if (QA_READ_TOOLS.has(name)) {
    return "reads";
  }

  if (QA_WRITE_TOOLS.has(name)) {
    return "writes";
  }

  if (name === QA_RENDER_TOOL) {
    return "renders";
  }

  return FORBIDDEN_TOOLS.has(name) ? "forbidden" : null;
}
