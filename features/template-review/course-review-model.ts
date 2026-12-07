import { assetAnchor } from "@/features/template-review/report";
import { ASSET_KIND_LABELS, assetKindFor } from "@/lib/length-targets";
import {
  type KyronContentSection,
  type KyronCourseReview,
  type KyronLessonMisconception,
  type KyronReviewActivity,
  type KyronReviewScene,
  type QaVideoFormatResult,
  VIDEO_FORMAT_LABELS,
} from "@/types/api";

// What the course review on "Check content & scenes" shows, worked out from
// the review copy without React, so it can be tested on its own.

export type ReviewAsset = {
  activity: KyronReviewActivity;
  kindLabel: string;
  anchor: string;
};

export type ReviewTopic = {
  key: string;
  title: string;
  // null for the "Other assets" group.
  section: KyronContentSection | null;
  assets: ReviewAsset[];
};

export type ReviewScenePart = {
  part: string;
  label: string;
  scenes: KyronReviewScene[];
};

// Kyron's presentation value once the template's background page is set.
const CUSTOM_BACKGROUND = "Custom background";

// Every topic in lesson order (also one without assets, since its objectives
// are content too), each with its assets in course order. Assets whose topic
// is unknown come last, as "Other assets".
export function reviewTopics(review: KyronCourseReview): ReviewTopic[] {
  const topics: ReviewTopic[] = review.sections.map((section) => ({
    key: `section-${section.id}`,
    title: section.topic ?? `Topic ${section.position}`,
    section,
    assets: [],
  }));
  const bySection = new Map(topics.map((topic) => [topic.section?.id, topic]));
  const other: ReviewAsset[] = [];

  for (const activity of review.activities) {
    const asset = { activity, kindLabel: kindLabel(activity), anchor: assetAnchor(activity.id) };
    const topic = activity.sectionId === null ? undefined : bySection.get(activity.sectionId);

    (topic ? topic.assets : other).push(asset);
  }

  return other.length > 0 ? [...topics, { key: "other", title: "Other assets", section: null, assets: other }] : topics;
}

// Video, Activity or Practice / quiz, as everywhere else in the app.
function kindLabel(activity: KyronReviewActivity): string {
  const kind = assetKindFor({ id: activity.id, type: "other", kyronType: activity.kyronType, question: null });

  return kind ? ASSET_KIND_LABELS[kind] : activity.typeLabel;
}

// An activity's scenes grouped by the video they belong to, in playback order.
export function sceneParts(scenes: KyronReviewScene[]): ReviewScenePart[] {
  const parts = new Map<string, ReviewScenePart>();

  for (const scene of scenes) {
    const part = parts.get(scene.part) ?? { part: scene.part, label: scene.partLabel, scenes: [] };

    part.scenes.push(scene);
    parts.set(scene.part, part);
  }

  return [...parts.values()];
}

// The CPE or Stevens template as it is in the course: its background page
// behind every scene, and its opening and closing pages. Read from the course
// itself, so it says what will be rendered; null when the course has no
// template and this check applied none.
export function videoFormatLine(review: KyronCourseReview, videoFormat: QaVideoFormatResult | null): string | null {
  const name = videoFormat ? (VIDEO_FORMAT_LABELS[videoFormat.format] ?? videoFormat.format) : null;
  const pages = review.activities.flatMap((activity) => activity.scenes.map((scene) => scene.formatPage));
  const parts: Array<[boolean, string]> = [
    [hasCustomBackground(review), "background page behind every scene"],
    [pages.includes("opening"), "opening page at the start of the course"],
    [pages.includes("closing"), "closing page at the end of the course"],
  ];
  const present = parts.filter(([found]) => found).map(([, text]) => text);
  const missing = parts.filter(([found]) => !found).map(([, text]) => text);
  const template = name ? `${name} template` : "Template";

  if (present.length === 0) {
    return name ? `${template}: not in this course.${videoFormat?.message ? ` ${videoFormat.message}` : ""}` : null;
  }

  return `${template}: ${present.join("; ")}.${missing.length > 0 ? ` Missing: ${missing.join("; ")}.` : ""}`;
}

// The template's background page can be shown (from the app's own file) when
// this check applied the template and the course has a custom background.
// The server serves it on the same format result.
export function showsFormatBackground(review: KyronCourseReview, videoFormat: QaVideoFormatResult | null): boolean {
  return (
    (videoFormat?.status === "applied" || videoFormat?.status === "already_applied" || videoFormat?.status === "incomplete") &&
    hasCustomBackground(review)
  );
}

function hasCustomBackground(review: KyronCourseReview): boolean {
  return review.presentation.some((item) => item.label === SLIDE_SETTING && item.value === CUSTOM_BACKGROUND);
}

// Kyron's name for its slide look setting. The stored label stays as Kyron
// names it (it is part of what was approved); the page says "Slide style",
// since "template" means only the CPE/Stevens pages here.
const SLIDE_SETTING = "Slide template";

export function presentationLabel(label: string): string {
  return label === SLIDE_SETTING ? "Slide style" : label;
}

// A picture's address for its next attempt: a new address after "Try again",
// so the browser asks the server again. The picture routes ignore "try".
export function pictureAttemptUrl(src: string, attempt: number): string {
  return attempt > 0 ? `${src}${src.includes("?") ? "&" : "?"}try=${attempt}` : src;
}

// "CPE template opening page"
export function formatPageLabel(page: "opening" | "closing", videoFormat: QaVideoFormatResult | null): string {
  const name = videoFormat ? (VIDEO_FORMAT_LABELS[videoFormat.format] ?? videoFormat.format) : null;

  return `${name ? `${name} template` : "Template"} ${page} page`;
}

// Where a lesson misconception sends the learner, by asset name when the
// asset is in the course.
export function misconceptionTarget(item: KyronLessonMisconception, review: KyronCourseReview): string | null {
  if (!item.targetActivityId) {
    return null;
  }

  const target = review.activities.find((activity) => activity.id === String(item.targetActivityId));

  return target
    ? `Remediation: ${target.name || `Activity ${target.id}`}`
    : `Remediation: activity ${item.targetActivityId} (an alternate path)`;
}
