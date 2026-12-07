import "server-only";

import { asRecord, readString, readStrings } from "@/server/qa/evaluators/parsing";
import {
  FORMAT_CLOSING_TITLE,
  FORMAT_OPENING_TITLE,
  parseActivity,
  type KyronLessonRecords,
  type KyronScene,
} from "@/server/qa/kyron-lesson";
import { MAX_FIELD_LENGTH } from "@/server/qa/snapshot";
import type { KyronContentSection, KyronCourseReview, KyronReviewActivity, KyronReviewScene } from "@/types/api";

import {
  label,
  lessonFieldValues,
  lessonMisconceptions,
  mapSection,
  presentation,
  readId,
  records,
  sceneRecords,
  sortedSections,
  vocabularyItems,
} from "./records";

// The full course as the person checks it before approving: lesson,
// presentation, topics, every asset's contents and scenes, vocabulary and
// misconceptions. Built from the same Kyron read as QA's packet. Named fields
// only are copied, so no signed link (pictures, previews, videos, captions)
// can reach the snapshot or the browser; a scene's picture is a yes/no.
export function mapCourseReview(
  source: Pick<KyronLessonRecords, "lesson" | "sections" | "activities" | "vocabulary" | "themeLayouts">,
): KyronCourseReview {
  const lesson = asRecord(source.lesson) ?? {};

  return {
    lessonFields: lessonFieldValues(lesson).map((field) => ({ label: field.label, value: cap(field.value) })),
    presentation: presentation(lesson, { withEditorState: false }).flatMap((item) => {
      const value = cap(item.value);

      return value ? [{ label: item.label, value }] : [];
    }),
    sections: sortedSections(source.sections).map((section, index) => reviewSection(mapSection(section, index))),
    misconceptions: lessonMisconceptions(lesson).flatMap((item) => {
      const name = cap(item.name);

      return name ? [{ ...item, name, description: cap(item.description) }] : [];
    }),
    vocabulary: vocabularyItems(source.vocabulary).flatMap((item) => {
      const id = readId(item.id);
      const term = cap(readString(item, "term"));

      return id && term ? [{ id: String(id), term, definition: cap(readString(item, "definition")) }] : [];
    }),
    activities: source.activities.map(reviewActivity),
    // Names and labels only, as read; outside the review's fingerprint.
    ...(source.themeLayouts?.length ? { themeLayouts: source.themeLayouts.map(({ name, label }) => ({ name, label })) } : {}),
  };
}

function reviewSection(section: KyronContentSection): KyronContentSection {
  return {
    ...section,
    topic: cap(section.topic),
    objectives: capAll(section.objectives),
    understandings: capAll(section.understandings),
    essentialQuestions: capAll(section.essentialQuestions),
  };
}

function reviewActivity(record: unknown): KyronReviewActivity {
  const raw = asRecord(record) ?? {};
  const activity = parseActivity(record);
  const scenes = sceneRecords(raw);
  const options = activity.responses.map((response) => ({
    id: String(response.id ?? ""),
    text: cap(response.text) ?? "",
    correct: response.correct,
  }));
  // With answer options, the answer explains them; without, it is the model
  // answer the tutor grades against.
  const isChoice = options.length > 0;

  return {
    id: String(activity.id),
    name: cap(activity.name) ?? "",
    kyronType: activity.type,
    typeLabel: label(activity.type) ?? "Activity",
    sectionId: activity.sectionId,
    // With scenes, the script is their narration in order.
    script: activity.scenes.length === 0 ? cap(activity.content) : null,
    question: cap(activity.question),
    explanation: isChoice ? cap(activity.answer) : null,
    modelAnswer: isChoice ? null : cap(activity.answer),
    options,
    modelAnswers: capAll(records(raw.answer_options).flatMap((item) => readString(item, "answer") ?? [])),
    questionBank: capAll(readStrings(raw, "question_bank")),
    knowledge: activity.knowledge.flatMap((item) => {
      const knowledge = cap(item.knowledge);

      return knowledge ? [{ knowledge, misconceptions: capAll(item.misconceptions) }] : [];
    }),
    scenes: activity.scenes.map((scene) => reviewScene(scene, scenes.get(scene.id) ?? {})),
  };
}

// Text and setup from QA's parse (plain text, in playback order), plus the
// image fit from the raw scene. The format's pages are kept and labelled:
// the person checks them too, while QA's own copy leaves them out.
function reviewScene(scene: KyronScene, raw: Record<string, unknown>): KyronReviewScene {
  return {
    id: scene.id,
    part: scene.part,
    partLabel: label(scene.part) ?? scene.part,
    title: cap(scene.title),
    onScreenText: cap(scene.text),
    narration: cap(scene.narration),
    layout: cap(scene.layout),
    avatarStyle: cap(scene.avatarStyle),
    imageFit: cap(readString(raw, "scene_image_fit")),
    formatPage: scene.title === FORMAT_OPENING_TITLE ? "opening" : scene.title === FORMAT_CLOSING_TITLE ? "closing" : null,
    media: { hasPicture: scene.hasImage, generationFailed: scene.generationFailed },
  };
}

// Each text is capped like QA's own copy, so one runaway field cannot bloat
// the snapshot.
function cap(value: string | null): string | null {
  const text = value?.trim();

  return text ? text.slice(0, MAX_FIELD_LENGTH) : null;
}

function capAll(values: string[]): string[] {
  return values.flatMap((value) => cap(value) ?? []);
}
