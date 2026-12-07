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

// The one generate flag QA sends: redrawing one scene's picture after QA's
// picture check found stray text in it (Kyron's generate_scene_image). True
// only for exactly that call: update_lesson_activity with the activity's id,
// its lock version and one video part holding one scene, whose id and
// generate_scene_image: true are all it carries. Anything more is refused like
// any other generate flag.
export function isScenePictureRedraw(name: string, args: Record<string, unknown>): boolean {
  if (name !== "update_lesson_activity") {
    return false;
  }

  const parts = Object.keys(args).filter((key) => key !== "id" && key !== "lesson_lock_version");
  const part = parts[0];

  if (
    parts.length !== 1 ||
    Object.keys(args).length !== 3 ||
    !/^[a-z_]+_video$/.test(part) ||
    typeof args.id !== "number" ||
    typeof args.lesson_lock_version !== "number"
  ) {
    return false;
  }

  const video = args[part];
  const scenes = video !== null && typeof video === "object" && !Array.isArray(video) ? (video as Record<string, unknown>).scenes : null;

  if (Object.keys(video ?? {}).length !== 1 || !Array.isArray(scenes) || scenes.length !== 1) {
    return false;
  }

  const scene = scenes[0] as Record<string, unknown> | null;

  return (
    scene !== null &&
    typeof scene === "object" &&
    Object.keys(scene).length === 2 &&
    typeof scene.id === "number" &&
    scene.generate_scene_image === true
  );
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
