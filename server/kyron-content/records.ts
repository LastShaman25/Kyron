import "server-only";

import { asRecord, readString, readStrings } from "@/server/qa/evaluators/parsing";
import type { KyronContentSection, KyronLessonMisconception } from "@/types/api";

// Helpers shared by the admin content view and the course review: both map
// the raw Kyron records field by field, so no signed link is ever copied.

// Activity fields that hold a video's scenes, in playback order.
export const VIDEO_PARTS = [
  "lecture_video",
  "question_video",
  "wait_video",
  "activity_question_video",
  "activity_wait_video",
  "analysis_wait_video",
] as const;

const URL_LIKE = /^(https?:|data:)/i;

export type SectionRecord = Record<string, unknown> & { id: number };

// The lesson's own fields, in the order Kyron shows them. fieldPath is set
// for the fields lesson-wide findings may change.
export function lessonFieldValues(
  lesson: Record<string, unknown>,
): Array<{ label: string; value: string | null; fieldPath: string | null }> {
  const minutes = typeof lesson.intended_time === "number" && lesson.intended_time > 0
    ? `${Math.round(lesson.intended_time / 60)} min`
    : null;

  return [
    { label: "Name", value: readString(lesson, "name"), fieldPath: "lesson.title" },
    { label: "Description", value: readString(lesson, "description"), fieldPath: null },
    { label: "Audience", value: readString(lesson, "audience"), fieldPath: "lesson.audience" },
    { label: "Objective", value: readString(lesson, "objective"), fieldPath: "lesson.objective" },
    { label: "Intended time", value: minutes, fieldPath: null },
    { label: "Lesson type", value: label(readString(lesson, "lesson_type")), fieldPath: null },
  ];
}

// Settings Kyron returns that the QA agent does not check. withEditorState
// false leaves out Kyron's own editor state ("Editor stage", "Unpublished
// changes"), which changes without anyone touching the course.
export function presentation(
  lesson: Record<string, unknown>,
  { withEditorState = true }: { withEditorState?: boolean } = {},
): Array<{ label: string; value: string }> {
  const voice = asRecord(lesson.tts_voice) ?? {};
  const avatar = readString(lesson, "avatar_display_name");
  const items: Array<[string, string | null]> = [
    ["Avatar", avatar ? `${avatar}${lesson.avatar_visible === false ? " (hidden)" : ""}` : null],
    ["Voice", [readString(voice, "label"), readString(voice, "provider")].filter(Boolean).join(" · ") || null],
    ["Accent", readString(asRecord(lesson.tts_accent) ?? {}, "accent")],
    ["Slide template", label(readString(lesson, "slide_template"))],
    ["Primary color", readString(lesson, "primary_color")],
    ["Slide text color", readString(lesson, "slide_text_color")],
    ["Logo on scenes", yesNo(lesson.should_scenes_show_logo)],
    // Kyron's own values, so the page shows what Kyron will draw: whether it
    // has a background picture (never its link), its doodle texture, and whose logo.
    [
      "Background picture",
      lesson.slide_template === "custom_background"
        ? readString(lesson, "custom_video_background_image_url")
          ? "Set"
          : "Not set"
        : null,
    ],
    ["Doodle background texture", yesNo(lesson.should_scenes_show_bg_texture)],
    [
      "Logo",
      lesson.logo_image_overridden === true ? "The lesson's own" : lesson.logo_image_overridden === false ? "The organization's" : null,
    ],
    ["Subtitle languages", readStrings(lesson, "subtitle_languages").join(", ") || null],
    ["Language", readString(lesson, "locale")],
    ["Grading", label(readString(lesson, "grading_scheme"))],
    ["Question attempts", typeof lesson.question_attempts === "number" ? String(lesson.question_attempts) : null],
    ["AI assistant muted", yesNo(lesson.mute_ai_assistant)],
    ...(withEditorState
      ? ([
          ["Editor stage", label(readString(lesson, "creation_stage"))],
          ["Unpublished changes", yesNo(lesson.has_unpublished_changes)],
        ] as Array<[string, string | null]>)
      : []),
  ];

  return items.flatMap(([itemLabel, value]) => (value && !isLink(value) ? [{ label: itemLabel, value }] : []));
}

export function lessonMisconceptions(lesson: Record<string, unknown>): KyronLessonMisconception[] {
  return records(lesson.lesson_misconceptions).flatMap((item) => {
    const name = readString(item, "name");

    return name
      ? [{ name, description: readString(item, "description"), targetActivityId: readId(item.target_activity_id) }]
      : [];
  });
}

export function mapSection(section: SectionRecord, index: number): KyronContentSection {
  return {
    id: section.id,
    position: typeof section.position === "number" ? section.position : index + 1,
    topic: readString(section, "topic"),
    objectives: readStrings(section, "structured_learning_objectives"),
    understandings: readStrings(section, "enduring_understandings"),
    essentialQuestions: records(section.essential_questions).flatMap((item) => {
      const question = readString(item, "question");

      return question ? [question] : [];
    }),
  };
}

export function sortedSections(value: unknown): SectionRecord[] {
  const items = records(asRecord(value)?.lesson_sections);

  return items
    .flatMap((item): SectionRecord[] => {
      const id = readId(item.id);

      return id ? [{ ...item, id }] : [];
    })
    .sort((left, right) => Number(left.position ?? 0) - Number(right.position ?? 0));
}

// Kyron returns the vocabulary as a list, or wrapped in vocabulary_items.
export function vocabularyItems(value: unknown): Array<Record<string, unknown>> {
  return records(Array.isArray(value) ? value : asRecord(value)?.vocabulary_items);
}

// An activity's raw scene records by scene id, across its video parts.
export function sceneRecords(activity: Record<string, unknown>): Map<string, Record<string, unknown>> {
  return new Map(
    VIDEO_PARTS.flatMap((part) =>
      records(asRecord(activity[part])?.scenes).map((scene) => [String(scene.id), scene] as const),
    ),
  );
}

export function listIds(value: unknown): number[] {
  return records(value).flatMap((item) => {
    const id = readId(item.id);

    return id ? [id] : [];
  });
}

export function records(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.flatMap((item) => {
    const record = asRecord(item);

    return record ? [record] : [];
  });
}

// "clarifying_conversation" → "Clarifying conversation".
export function label(value: string | null): string | null {
  const text = value?.replace(/_/g, " ").trim();

  return text ? text.charAt(0).toUpperCase() + text.slice(1) : null;
}

export function yesNo(value: unknown): string | null {
  return typeof value === "boolean" ? (value ? "Yes" : "No") : null;
}

export function readId(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

// A setting whose value is itself a link (an image or a sample) is never shown.
export function isLink(value: string): boolean {
  return URL_LIKE.test(value);
}
