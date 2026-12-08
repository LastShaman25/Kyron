import "server-only";

import { createHash } from "node:crypto";

import { KyronMcpError } from "@/server/kyron-mcp/errors";
import { type ReadPurpose, withKyronReader, withKyronWriter } from "@/server/kyron-mcp/service";
import type { KyronToolReader } from "@/server/kyron-mcp/types";
import type { KyronBuildCheck, QaActivity, QaActivityType, QaLessonContent, QaQuestion, QaScene } from "@/types/api";

import { ContentConflictError, RenderNotSentError } from "./content-errors";
import {
  besideTemplateSetup,
  closingTarget,
  coversTemplate,
  FORMAT_CLOSING_TITLE,
  FORMAT_OPENING_TITLE,
  FORMAT_PAGE_SETUP,
  type FormatPage,
  formatPageTitle,
  isFormatScene,
  LECTURE_STYLE_TYPES,
  openingTarget,
  pageRepairs,
  parseThemeLayouts,
  type TemplateSetting,
  templateSettingNeeds,
  type ThemeLayout,
} from "./scene-layouts";
import { MAX_FIELD_LENGTH, readActivityField, readLessonField, replaceOnce } from "./snapshot";
import type { LessonPacket } from "./types";

export const VOCABULARY_ACTIVITY_ID = "vocabulary";

// Activity fields that hold a video's scenes, in playback order.
const VIDEO_FIELDS = [
  "lecture_video",
  "question_video",
  "wait_video",
  "activity_question_video",
  "activity_wait_video",
  "analysis_wait_video",
] as const;
const INSTRUCTION_TYPES = new Set(["introduction", "lecture", "conclusion"]);
const MAX_ACTIVITIES = 200;
const PAGE_SIZE = 100;
const SCENE_FIELD = /^scenes\.([^.]+)\.(narration|title|onScreenText)$/;
const TERM_FIELD = /^vocabulary\.([^.]+)\.(term|definition)$/;
const KYRON_SCENE_FIELDS = { narration: "scene_narration", title: "scene_title", onScreenText: "scene_text" } as const;
const KYRON_LESSON_FIELDS: Record<string, string> = {
  "lesson.title": "name",
  "lesson.audience": "audience",
  "lesson.objective": "objective",
};
const CONFLICT_MESSAGE = /409|conflict|lock.?version|stale|has changed/i;
const CAPTIONS_TIMEOUT_MS = 20_000;

export type KyronLesson = {
  id: number;
  name: string;
  description: string | null;
  audience: string | null;
  objective: string | null;
  intendedTime: number | null;
  lessonType: string | null;
};

export type KyronSection = { id: number; position: number; topic: string | null; objectives: string[] };

export type KyronScene = {
  id: string;
  part: string;
  title: string;
  text: string;
  narration: string;
  // The stored HTML, so an edit keeps the same formatting.
  rawText: string;
  rawNarration: string;
  hasVideo: boolean;
  // Signed link to the rendered captions; used once, never stored.
  captionsUrl: string | null;
  // The scene's setup: Kyron's layout, how the avatar shows, whether it has a
  // picture (the signed link itself is never kept), and whether Kyron failed
  // to generate it.
  layout: string | null;
  avatarStyle: string | null;
  hasImage: boolean;
  generationFailed: boolean;
};

export type KyronActivity = {
  id: number;
  name: string;
  type: string;
  content: string;
  rawContent: string;
  question: string | null;
  answer: string | null;
  responses: Array<{ id: number | null; text: string; correct: boolean }>;
  knowledge: Array<{ knowledge: string; misconceptions: string[] }>;
  scenes: KyronScene[];
  sectionId: number | null;
  questionBankSize: number;
};

export type KyronTerm = { id: number; term: string; definition: string | null };

export type KyronLessonData = {
  status: string;
  lesson: KyronLesson;
  sections: KyronSection[];
  activities: KyronActivity[];
  vocabulary: KyronTerm[];
};

// What one read of a draft returns, before parsing. QA's packet and the
// person's review copy of the course are both built from it. Held in memory
// only: the records carry signed media links.
export type KyronLessonRecords = {
  collection: unknown;
  lesson: unknown;
  sections: unknown;
  activities: unknown[];
  vocabulary: unknown;
  // The layouts the lesson's theme can draw (names and labels only); null
  // when not asked for or Kyron did not say.
  themeLayouts?: ThemeLayout[] | null;
};

// Reads a generated draft through Kyron MCP: collection → draft lesson →
// sections → activities, plus the vocabulary. Only read-only tools are called.
export async function readKyronLessonData(draftId: number): Promise<KyronLessonData> {
  return parseKyronLessonData(await readKyronLessonRecords(draftId, "qa.read", { themeLayouts: false }));
}

// The same reads, in the same order, keeping Kyron's records as returned,
// then the layouts the lesson's theme can draw (unless themeLayouts is false).
// The purpose labels the log: QA's own read, or one a person's course review
// asked for.
export async function readKyronLessonRecords(
  draftId: number,
  purpose: ReadPurpose = "qa.read",
  { themeLayouts = true }: { themeLayouts?: boolean } = {},
): Promise<KyronLessonRecords> {
  return withKyronReader(async (read) => {
    const collection = await read("get_lesson_collection", { id: draftId });
    const lesson = await read("get_lesson", { id: parseCollection(collection, draftId).lessonId });
    const lessonId = parseLesson(lesson).id;
    const { activities: listed, rawSections } = await listActivities(read, lessonId);
    const activities: unknown[] = [];

    for (const { id } of listed) {
      activities.push(await read("get_lesson_activity", { id }));
    }

    const vocabulary = await read("list_vocabulary_items", { lesson_id: lessonId });

    return {
      collection,
      lesson,
      sections: rawSections,
      activities,
      vocabulary,
      ...(themeLayouts ? { themeLayouts: await readThemeLayouts(read, activities) } : {}),
    };
  }, purpose);
}

// The layouts the lesson's theme can draw: Kyron offers one scene its theme's
// layouts (the same list for every kind of scene, Dec 2026). Asked of the
// first scene that is not a template page. Unknown only when Kyron does not
// let QA ask (the same for every read) or answers with no list; any other
// failure fails the read like the rest of it, so a hiccup is retried instead
// of the checks that need the layouts quietly passing.
async function readThemeLayouts(read: KyronToolReader, activities: unknown[]): Promise<ThemeLayout[] | null> {
  const sceneId = firstSceneId(activities);

  if (!sceneId) {
    return null;
  }

  try {
    return parseThemeLayouts(await read("list_scene_layout_previews", { id: sceneId }));
  } catch (error) {
    if (error instanceof KyronMcpError && error.code === "KYRON_MCP_TOOL_NOT_ALLOWED") {
      return null;
    }

    throw error;
  }
}

function firstSceneId(activities: unknown[]): number | null {
  for (const activity of activities) {
    const record = asRecord(activity);

    for (const field of VIDEO_FIELDS) {
      const part = asRecord(record?.[field]);

      for (const item of Array.isArray(part?.scenes) ? part.scenes : []) {
        const scene = asRecord(item);
        const id = readId(scene?.id);

        if (id && !isFormatScene(readText(scene?.scene_title))) {
          return id;
        }
      }
    }
  }

  return null;
}

// QA's lesson data from one read's records; refuses the same malformed
// responses the read does.
export function parseKyronLessonData(records: KyronLessonRecords): KyronLessonData {
  const collection = parseCollection(records.collection, readId(asRecord(records.collection)?.id));

  return {
    status: collection.status,
    lesson: parseLesson(records.lesson),
    sections: sortSections(parseSections(records.sections)),
    activities: records.activities.map((record) => parseActivity(record)),
    vocabulary: parseVocabulary(records.vocabulary),
  };
}

// Reads one field again, for the check before and after a write.
export async function readKyronField(
  draftId: number,
  activityId: string,
  fieldPath: string,
): Promise<string | null> {
  return withKyronReader(async (read) => {
    if (activityId === VOCABULARY_ACTIVITY_ID || fieldPath.startsWith("lesson.")) {
      const { lessonId } = await readCollection(read, draftId);

      if (fieldPath.startsWith("lesson.")) {
        return readLessonField(mapLessonContent(parseLesson(await read("get_lesson", { id: lessonId })), []), fieldPath);
      }

      const terms = parseVocabulary(await read("list_vocabulary_items", { lesson_id: lessonId }));

      return readActivityField(vocabularyActivity(terms), fieldPath);
    }

    const id = activityNumber(activityId);

    return readActivityField(mapKyronActivity(parseActivity(await read("get_lesson_activity", { id }))), fieldPath);
  });
}

// Writes one field with the lesson's current lock version, so Kyron refuses
// the edit if anyone changed the lesson since. A refusal becomes a conflict.
export async function writeKyronField(
  draftId: number,
  activityId: string,
  fieldPath: string,
  value: string,
): Promise<void> {
  await withKyronWriter(async ({ read, write }) => {
    const { lessonId } = await readCollection(read, draftId);
    const lockVersion = parseLockVersion(await read("get_lesson_lock_version", { id: lessonId }));
    const detail = { activityId, fieldPath, valueHash: createHash("sha256").update(value).digest("hex").slice(0, 12) };

    try {
      const term = TERM_FIELD.exec(fieldPath);

      if (activityId === VOCABULARY_ACTIVITY_ID && term) {
        await write("update_vocabulary_item", { id: Number(term[1]), [term[2]]: value }, detail);
      } else if (KYRON_LESSON_FIELDS[fieldPath]) {
        await write(
          "update_lesson",
          { id: lessonId, [KYRON_LESSON_FIELDS[fieldPath]]: value, lesson_lock_version: lockVersion },
          detail,
        );
      } else {
        const activity = parseActivity(await read("get_lesson_activity", { id: activityNumber(activityId) }));

        await write(
          "update_lesson_activity",
          { id: activity.id, ...buildActivityUpdate(activity, fieldPath, value), lesson_lock_version: lockVersion },
          detail,
        );
      }
    } catch (error) {
      if (error instanceof KyronMcpError && error.code === "KYRON_INVALID_RESPONSE" && CONFLICT_MESSAGE.test(error.message)) {
        throw new ContentConflictError("The Kyron lesson changed since it was checked, so the fix was not applied.");
      }

      throw error;
    }
  });
}

// Starts Kyron's render of every video in the lesson. Called only after the
// script passed QA, and at most twice per run.
// Anything that fails before the render tool is called is a RenderNotSentError,
// so it can be retried; once the call started, Kyron may have taken it.
export async function requestKyronRender(draftId: number): Promise<string> {
  let sending = false;

  try {
    return await withKyronWriter(async ({ read, write }) => {
      const { lessonId } = await readCollection(read, draftId);

      sending = true;
      await write("regenerate_all_lesson_videos", { id: lessonId });

      return `kyron-render:${lessonId}:${Date.now()}`;
    });
  } catch (error) {
    throw sending ? error : new RenderNotSentError(error);
  }
}

// Where Kyron's render stands. Kyron's publish check lists the videos still
// missing while it renders; each video part also carries its own status
// ("ok", "error", or null when not rendered). A video that fails can keep its
// old file, so the publish check alone would call the render done.
// While the publish check lists missing videos, only activities in error are
// read in full. Once it is clear, a full check reads every activity in full,
// and the light checks in between (see LIGHT_CHECKS_BETWEEN_FULL) only the
// ones whose list status is neither "ok" nor empty, old errors, and videos
// last seen rendering. A light check's "done" or "failed" is confirmed by reading the
// rest in full, unless resultCounts is false (the caller ignores it anyway).
// memory: what the earlier checks of this render saw (see KyronRenderMemory).
export async function readKyronRenderStatus(
  draftId: number,
  memory: KyronRenderMemory = NO_RENDER_MEMORY,
  { resultCounts = true }: { resultCounts?: boolean } = {},
): Promise<KyronRenderStatus> {
  return withKyronReader(async (read) => {
    const { lessonId } = await readCollection(read, draftId);
    const problems = parseVideoProblems(await read("validate_lesson", { id: lessonId }));
    const { activities } = await listActivities(read, lessonId);
    const clear = problems.length === 0;
    const full = clear && !lightCheckAllowed(memory);
    const watched = new Set([...memory.staleFailures, ...(memory.renderingIds ?? [])]);
    const states: KyronRenderActivity[] = [];

    for (const activity of activities) {
      const inFull = clear
        ? full || !looksSettled(activity.status) || watched.has(activity.id)
        : isFailedStatus(activity.status);

      states.push(await renderState(read, activity, inFull));
    }

    let decision = decideRenderStatus(problems, states, memory);
    let readAll = states.every((state) => state.videos !== null);

    // Read the activities a light check skipped before its verdict counts,
    // deciding again from the same memory.
    if (clear && !readAll && resultCounts && decision.status.status !== "pending") {
      for (const [index, state] of states.entries()) {
        states[index] = state.videos === null ? await renderState(read, state, true) : state;
      }

      decision = decideRenderStatus(problems, states, memory);
      readAll = true;
    }

    return {
      status: decision.status,
      memory: {
        ...decision.memory,
        // After a check with videos listed missing, the next clear one is full.
        ...(clear ? { checksSinceFull: full || readAll ? 0 : (memory.checksSinceFull ?? 0) + 1 } : {}),
        renderingIds: states.filter(showsRendering).map((state) => state.id),
      },
    };
  });
}

// One activity's render state: from its list entry, or read in full with
// each video part's status.
async function renderState(
  read: KyronToolReader,
  activity: Pick<KyronRenderActivity, "id" | "name" | "status">,
  inFull: boolean,
): Promise<KyronRenderActivity> {
  const record = inFull ? asRecord(await read("get_lesson_activity", { id: activity.id })) : null;

  return {
    id: activity.id,
    name: activity.name,
    status: readText(record?.status) ?? activity.status,
    videos: record ? parseVideoParts(record) : null,
  };
}

// A light check is allowed only on memory from the checks that write it, and
// at most LIGHT_CHECKS_BETWEEN_FULL times in a row.
function lightCheckAllowed(memory: KyronRenderMemory): boolean {
  const since = memory.checksSinceFull;

  return (
    Array.isArray(memory.renderingIds) &&
    typeof since === "number" &&
    Number.isSafeInteger(since) &&
    since >= 0 &&
    since < LIGHT_CHECKS_BETWEEN_FULL
  );
}

// "ok", or no status yet: a list entry that shows nothing to look at.
function looksSettled(status: string | null): boolean {
  return status === null || status === "ok";
}

// The activities in error just before a render is requested (one call per
// topic): their error belongs to an earlier render.
export async function readKyronFailedVideos(draftId: number): Promise<number[]> {
  return withKyronReader(async (read) => {
    const { lessonId } = await readCollection(read, draftId);

    return (await listActivities(read, lessonId)).activities
      .filter((activity) => isFailedStatus(activity.status))
      .map((activity) => activity.id);
  });
}

// A read-only look at a Kyron build that is taking too long or failed: the
// activities whose status shows an error, read in full for the video parts and
// scenes that failed. Reads only; nothing is sent to Kyron.
export async function readKyronBuildProblems(draftId: number): Promise<KyronBuildCheck> {
  return withKyronReader(async (read) => {
    const { lessonId, status } = await readCollection(read, draftId);
    const { activities } = await listActivities(read, lessonId);
    const failed: KyronBuildCheck["failed"] = [];

    for (const activity of activities.filter((candidate) => isFailedStatus(candidate.status))) {
      const record = asRecord(await read("get_lesson_activity", { id: activity.id }));

      failed.push({
        activityId: activity.id,
        sectionId: activity.sectionId ?? null,
        name: activity.name,
        ...failedParts(record),
      });
    }

    return {
      checkedAt: new Date().toISOString(),
      collectionStatus: status,
      lessonId,
      activityCount: activities.length,
      failed,
    };
  });
}

// The video parts whose render failed, and how many scenes failed to generate.
export function failedParts(record: Record<string, unknown> | null): { parts: string[]; failedScenes: number } {
  const parts: string[] = [];
  let failedScenes = 0;

  for (const field of VIDEO_FIELDS) {
    const part = asRecord(record?.[field]);

    if (!part) {
      continue;
    }

    const scenes = (Array.isArray(part.scenes) ? part.scenes : []).map(asRecord);
    const sceneFailures = scenes.filter(
      (scene) =>
        isFailedStatus(readText(scene?.scene_generation_status)) || isFailedStatus(readText(scene?.scene_preview_status)),
    ).length;

    failedScenes += sceneFailures;

    if (isFailedStatus(readText(part.video_status)) || sceneFailures > 0) {
      parts.push(field);
    }
  }

  return { parts, failedScenes };
}

// The scenes the video format adds (see ./scene-layouts).
export { FORMAT_CLOSING_TITLE, FORMAT_OPENING_TITLE, isFormatScene };

export type KyronFormatSetup = {
  primaryColor: string;
  textColor: string;
  // 1920x1080 PNGs, made only when a write needs them: every scene's
  // background, and the two full-frame pages; and the template's logo.
  background: () => Promise<Buffer>;
  opening: () => Promise<Buffer>;
  closing: () => Promise<Buffer>;
  logo: () => Promise<Buffer>;
  openingNarration: string;
  closingNarration: string;
};

export type FormatPageOutcome = {
  // ok: in place as it should be; added; repaired (its setup or picture);
  // no_place: the course has no lecture-style activity to hold it; missing:
  // not added (at render time, or without the template's theme).
  status: "ok" | "added" | "repaired" | "no_place" | "missing";
  // The activity it is in, or belongs in.
  activityName: string | null;
  // In a lecture, because the course has no Introduction (opening page) or
  // Conclusion (closing page).
  fallback: boolean;
};

export type KyronFormatOutcome = {
  // ok: the theme was already set; applied: set now; not_applied: not set,
  // and not allowed to be (videos were rendered).
  theme: "ok" | "applied" | "not_applied";
  // The template's other lesson settings set now (background picture again,
  // doodle texture off, logo); the theme itself is told above.
  settings: TemplateSetting[];
  // Content scenes moved off "Full Image", where their picture hid the template.
  scenesMoved: number;
  opening: FormatPageOutcome;
  closing: FormatPageOutcome;
};

export type FormatApplyOptions = {
  // False once videos were rendered: a new background makes Kyron re-render
  // every video.
  mayChangeTheme?: boolean;
  // False at render time: the course was approved without a missing page.
  mayAddPages?: boolean;
};

type LectureScene = {
  id: number;
  order: number;
  title: string | null;
  layout: string | null;
  avatarStyle: string | null;
  imageFit: string | null;
  hasPicture: boolean;
};

const NO_PAGE: FormatPageOutcome = { status: "missing", activityName: null, fallback: false };

// Applies a video format to a generated lesson, before QA and the person's
// review: the template's page as the background of every scene (the lesson's
// custom-background theme, Kyron's doodle texture off, the template's logo as
// the lesson's logo, Kyron's logo setting off), content scenes off "Full Image" so their
// picture no longer hides the template, an opening page at the start of the
// course and a closing page at its end, both full-frame ("Full Image", avatar
// hidden). Settings and pages already there are checked and repaired: the
// first pages were written in a layout the theme cannot draw, which made their
// videos fail. Lesson settings and scenes change only before any render, since
// a new background makes Kyron re-render every video. Nothing is rendered: no
// render flags are sent, and the approved render draws the videos. Safe to
// repeat.
export async function applyKyronVideoFormat(
  draftId: number,
  setup: KyronFormatSetup,
  { mayChangeTheme = true, mayAddPages = true }: FormatApplyOptions = {},
): Promise<KyronFormatOutcome> {
  return withKyronWriter(async ({ read, write }) => {
    const { lessonId } = await readCollection(read, draftId);
    const { activities } = await listActivities(read, lessonId);
    const lectures = activities.filter((activity) => LECTURE_STYLE_TYPES.has(activity.type ?? ""));
    // Each write is decided from a record read after its lock version, so an
    // edit made in between (another apply, a person in Kyron Studio) makes
    // Kyron refuse the write instead of adding a page twice.
    const lockVersion = async () => parseLockVersion(await read("get_lesson_lock_version", { id: lessonId }));
    const readActivity = async (id: number) => asRecord(await read("get_lesson_activity", { id }));
    const readLesson = async () => asRecord(await read("get_lesson", { id: lessonId }));
    const upload = async (bytes: Buffer, filename: string) => uploadToKyron(write, bytes, filename);
    const needs = templateSettingNeeds(await readLesson());
    let theme: KyronFormatOutcome["theme"] = needs.includes("theme") ? "not_applied" : "ok";
    let settings: TemplateSetting[] = [];

    if (needs.length > 0 && mayChangeTheme) {
      const background = needs.includes("background") ? await upload(await setup.background(), "video-background.png") : null;
      const logo = needs.includes("logo") ? await upload(await setup.logo(), "video-logo.png") : null;
      const lock = await lockVersion();
      // Only what is still missing after the lock, and only with its upload.
      const fresh = templateSettingNeeds(await readLesson()).filter(
        (setting) => (setting !== "background" || background) && (setting !== "logo" || logo),
      );

      if (fresh.length > 0) {
        await write("update_lesson", {
          id: lessonId,
          ...(fresh.includes("theme")
            ? { slide_template: "custom_background", primary_color: setup.primaryColor, slide_text_color: setup.textColor }
            : {}),
          ...(fresh.includes("background") ? { image_signed_id: background } : {}),
          ...(fresh.includes("texture") ? { should_scenes_show_bg_texture: false } : {}),
          // Kyron's logo stays off: the template's page carries it (see TemplateSetting).
          ...(fresh.includes("theme") || fresh.includes("logo") ? { should_scenes_show_logo: false } : {}),
          ...(fresh.includes("logo") ? { logo_image_signed_id: logo } : {}),
          lesson_lock_version: lock,
        });
      }

      theme = needs.includes("theme") ? "applied" : "ok";
      settings = fresh.filter((setting) => setting !== "theme");
    }

    // Without the template's theme its pages would sit on Kyron's own look.
    if (theme === "not_applied") {
      return { theme, settings, scenesMoved: 0, opening: NO_PAGE, closing: NO_PAGE };
    }

    // A scene whose picture fills the frame hides the template: it moves to
    // "Image Left". Like the settings, only before any render, and not at
    // render time (the person approved the course as it is).
    let scenesMoved = 0;

    if (mayChangeTheme && mayAddPages) {
      for (const activity of lectures) {
        if (!lectureScenes(await readActivity(activity.id)).some(coversTemplate)) {
          continue;
        }

        const lock = await lockVersion();
        const covering = lectureScenes(await readActivity(activity.id)).filter(coversTemplate);

        if (covering.length === 0) {
          continue;
        }

        await write("update_lesson_activity", {
          id: activity.id,
          lesson_lock_version: lock,
          lecture_video: { scenes: covering.map((scene) => ({ id: scene.id, ...besideTemplateSetup(scene) })) },
        });
        scenesMoved += covering.length;
      }
    }

    // The pages are looked for in every lecture-style activity, so one is
    // never added twice when its activity is not the one it would go in now.
    const records = new Map<number, Record<string, unknown> | null>();

    for (const activity of lectures) {
      records.set(activity.id, await readActivity(activity.id));
    }

    const outcome = async (page: FormatPage): Promise<FormatPageOutcome> => {
      const title = formatPageTitle(page);
      const home = page === "opening" ? "introduction" : "conclusion";
      const copies = lectures.flatMap((activity) =>
        lectureScenes(records.get(activity.id) ?? null)
          .filter((scene) => scene.title === title)
          .map((scene) => ({ activity, scene })),
      );

      if (copies.length > 0) {
        let repaired = false;

        for (const copy of copies) {
          repaired = (await repairPage(page, copy.activity.id, copy.scene)) || repaired;
        }

        return {
          status: repaired ? "repaired" : "ok",
          activityName: copies[0].activity.name,
          fallback: copies[0].activity.type !== home,
        };
      }

      const target = page === "opening" ? openingTarget(lectures) : closingTarget(lectures);

      if (!target) {
        return { status: "no_place", activityName: null, fallback: false };
      }

      const place = { activityName: target.name, fallback: target.type !== home };

      if (!mayAddPages) {
        return { status: "missing", ...place };
      }

      return { status: (await addPage(page, target.id)) ? "added" : "ok", ...place };
    };

    // A page in another setup, or without its picture, gets the full-frame
    // setup (and its picture again). Only that scene changes; its narration
    // and order stay. Returns whether anything was written.
    const repairPage = async (page: FormatPage, activityId: number, seen: LectureScene): Promise<boolean> => {
      const needs = pageRepairs(seen);

      if (!needs.setup && !needs.picture) {
        return false;
      }

      const imageSignedId = needs.picture ? await upload(await setup[page](), `${page}-page.png`) : null;
      const lock = await lockVersion();
      const current = lectureScenes(await readActivity(activityId)).find(
        (scene) => scene.id === seen.id && scene.title === formatPageTitle(page),
      );
      const fresh = current ? pageRepairs(current) : null;

      if (!current || !fresh || (!fresh.setup && !(fresh.picture && imageSignedId))) {
        return false;
      }

      await write("update_lesson_activity", {
        id: activityId,
        lesson_lock_version: lock,
        lecture_video: {
          scenes: [
            {
              id: current.id,
              ...FORMAT_PAGE_SETUP,
              ...(fresh.picture && imageSignedId ? { scene_image_signed_id: imageSignedId } : {}),
            },
          ],
        },
      });

      return true;
    };

    // The opening page goes first (the activity's scenes move one place
    // down), the closing page last. Returns whether it was added.
    const addPage = async (page: FormatPage, activityId: number): Promise<boolean> => {
      const imageSignedId = await upload(await setup[page](), `${page}-page.png`);
      const lock = await lockVersion();
      // Read again: if one activity takes both pages, it already moved down.
      const current = await readActivity(activityId);
      const scenes = lectureScenes(current);

      if (!current || scenes.some((scene) => scene.title === formatPageTitle(page))) {
        return false;
      }

      const narration = page === "opening" ? setup.openingNarration : setup.closingNarration;
      const scenesToWrite =
        page === "opening"
          ? [
              ...scenes.map((scene) => ({ id: scene.id, scene_order: scene.order + 1 })),
              formatScene(
                formatPageTitle(page),
                scenes.reduce((lowest, scene) => Math.min(lowest, scene.order), scenes[0]?.order ?? 0),
                imageSignedId,
                narration,
              ),
            ]
          : [
              formatScene(
                formatPageTitle(page),
                scenes.reduce((highest, scene) => Math.max(highest, scene.order), -1) + 1,
                imageSignedId,
                narration,
              ),
            ];

      await write("update_lesson_activity", {
        id: activityId,
        lesson_lock_version: lock,
        lecture_video: { scenes: scenesToWrite },
      });

      return true;
    };

    const opening = await outcome("opening");
    const closing = await outcome("closing");

    return { theme, settings, scenesMoved, opening, closing };
  });
}

// Asks Kyron to redraw one scene's picture (generate_scene_image), after QA's
// picture check found stray text in it. Only that scene changes; nothing
// renders. The scene must still be in the activity's part, or nothing is sent.
// Returns whether the request was sent.
export async function requestScenePictureRedraw(activityId: number, part: string, sceneId: number): Promise<boolean> {
  if (!/^[a-z_]+_video$/.test(part)) {
    return false;
  }

  return withKyronWriter(async ({ read, write }) => {
    // A lock conflict (another write to the lesson in between) means Kyron
    // applied nothing, so the request is read again and sent once more.
    for (let attempt = 1; ; attempt += 1) {
      const activity = asRecord(await read("get_lesson_activity", { id: activityId }));
      const lessonId = readId(activity?.lesson_id);
      const scenes = asRecord(activity?.[part])?.scenes;
      const present = Array.isArray(scenes) && scenes.some((scene) => readId(asRecord(scene)?.id) === sceneId);

      if (!lessonId || !present) {
        return false;
      }

      const lock = parseLockVersion(await read("get_lesson_lock_version", { id: lessonId }));

      try {
        await write("update_lesson_activity", {
          id: activityId,
          lesson_lock_version: lock,
          [part]: { scenes: [{ id: sceneId, generate_scene_image: true }] },
        });

        return true;
      } catch (error) {
        const conflict =
          error instanceof KyronMcpError && error.code === "KYRON_INVALID_RESPONSE" && CONFLICT_MESSAGE.test(error.message);

        if (!conflict || attempt >= 2) {
          throw error;
        }
      }
    }
  });
}

// A full-frame page with the avatar hidden.
function formatScene(title: string, order: number, imageSignedId: string, narration: string): Record<string, unknown> {
  return {
    scene_order: order,
    scene_title: title,
    ...FORMAT_PAGE_SETUP,
    scene_image_signed_id: imageSignedId,
    scene_narration: narration,
  };
}

// A lecture video's scenes with their order, title and setup (whether there
// is a picture, never its link).
function lectureScenes(record: Record<string, unknown> | null): LectureScene[] {
  const part = asRecord(record?.lecture_video);

  return (Array.isArray(part?.scenes) ? part.scenes : []).flatMap((item) => {
    const scene = asRecord(item);
    const id = readId(scene?.id);

    return scene && id
      ? [
          {
            id,
            order: typeof scene.scene_order === "number" ? scene.scene_order : 0,
            title: readText(scene.scene_title),
            layout: readText(scene.scene_layout),
            avatarStyle: readText(scene.avatar_style),
            imageFit: readText(scene.scene_image_fit),
            hasPicture: Boolean(readText(scene.scene_image_url)),
          },
        ]
      : [];
  });
}

const UPLOAD_TIMEOUT_MS = 30_000;

// Kyron takes files as signed IDs: ask for an upload target, then PUT the
// bytes to it with exactly the headers Kyron gave.
async function uploadToKyron(
  write: (name: string, args: Record<string, unknown>) => Promise<unknown>,
  bytes: Buffer,
  filename: string,
): Promise<string> {
  const target = asRecord(
    await write("create_direct_upload", {
      filename,
      byte_size: bytes.byteLength,
      checksum: createHash("md5").update(bytes).digest("base64"),
      content_type: "image/png",
    }),
  );
  const signedId = readText(target?.signed_id);
  const directUpload = asRecord(target?.direct_upload);
  const url = readText(directUpload?.url);
  const headers = asRecord(directUpload?.headers) ?? {};

  if (!signedId || !url || !url.startsWith("https://")) {
    throw invalid("upload target is missing");
  }

  const response = await fetch(url, {
    method: "PUT",
    headers: Object.fromEntries(Object.entries(headers).map(([key, value]) => [key, String(value)])),
    body: new Uint8Array(bytes),
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new KyronMcpError("KYRON_INVALID_RESPONSE", `Kyron did not accept the ${filename} upload (HTTP ${response.status}).`);
  }

  return signedId;
}

// inProgress is false when the render only waits on videos that still show
// an earlier render's error: that alone does not show this render running.
// A failure names the activities whose video failed, when Kyron said which.
type RenderResult =
  | { status: "pending"; inProgress: boolean; detail?: string }
  | { status: "done" }
  | { status: "failed"; message: string; activityIds: number[] };

// Kept between the checks of one render:
// - staleFailures: activities whose video had already failed before this
//   render and have not been seen rendering again since;
// - sawRendering: another video was seen rendering during this render;
// - staleWaits: checks in a row where only those stale videos were left;
// - checksSinceFull: light checks in a row since every activity was last read
//   in full (missing: the next check with the publish check clear is full);
// - renderingIds: activities the last check saw rendering on a video part,
//   read in full by the light checks that follow.
export type KyronRenderMemory = {
  staleFailures: number[];
  sawRendering: boolean;
  staleWaits: number;
  checksSinceFull?: number;
  renderingIds?: number[];
};

export type KyronRenderStatus = { status: RenderResult; memory: KyronRenderMemory };

export const NO_RENDER_MEMORY: KyronRenderMemory = { staleFailures: [], sawRendering: false, staleWaits: 0 };

// Checks (30 s apart) a video still showing its old error is waited on once
// nothing else is left: after other videos were seen rendering, and when none
// were (Kyron kept every old file; the first render took 16 minutes).
const STALE_WAITS_AFTER_RENDERING = 10;
const STALE_WAITS_WITHOUT_RENDERING = 40;

// With the publish check clear, every activity is read in full on the first
// check and after this many light checks in a row (about every 2 minutes). In
// between, an activity whose list says "ok" may show rendering or failing
// only on a video part; the next full check, or the confirmation before a
// verdict that counts, finds it.
const LIGHT_CHECKS_BETWEEN_FULL = 3;

export type KyronVideoProblem = { name: string; activityIds: number[] };

// Render state only: kept apart from the lesson content, so a render never
// looks like a content change.
export type KyronRenderActivity = {
  id: number;
  name: string;
  status: string | null;
  // Each video part's status; null when the activity was not read in full.
  videos: Array<{ part: string; status: string | null; narrated: boolean }> | null;
};

const MAX_NAMED_VIDEOS = 3;
const MAX_VIDEO_NAME_LENGTH = 60;

export function decideRenderStatus(
  problems: KyronVideoProblem[],
  activities: KyronRenderActivity[],
  memory: KyronRenderMemory = NO_RENDER_MEMORY,
): KyronRenderStatus {
  // An activity still in error since before the render has not been seen
  // rendering again: its error is the earlier render's. Once it shows
  // anything else, a later error is this render's.
  const stale = new Set(
    memory.staleFailures.filter((id) => activities.some((activity) => activity.id === id && stillInError(activity))),
  );
  const waiting = activities.filter((activity) => stale.has(activity.id));
  const failed = activities.filter((activity) => renderFailed(activity) && !stale.has(activity.id));
  const failedIds = new Set(failed.map((activity) => activity.id));
  const isFailure = (problem: KyronVideoProblem) => /fail/i.test(problem.name);
  // Kyron's own "failed" problems, unless they only name stale activities.
  const reported = problems.filter(
    (problem) => isFailure(problem) && (problem.activityIds.length === 0 || problem.activityIds.some((id) => !stale.has(id))),
  );
  const othersRendering =
    problems.some((problem) => !isFailure(problem) && problem.activityIds.length === 0) ||
    problems.some((problem) => !isFailure(problem) && problem.activityIds.some((id) => !stale.has(id) && !failedIds.has(id))) ||
    activities.some((activity) => !stale.has(activity.id) && showsRendering(activity));
  const sawRendering = memory.sawRendering || othersRendering;
  const result = (status: RenderResult, staleWaits = 0): KyronRenderStatus => ({
    status,
    memory: { staleFailures: [...stale], sawRendering, staleWaits },
  });

  if (othersRendering) {
    return result({ status: "pending", inProgress: true });
  }

  // Everything else is over: a failure is reported now, with any video still
  // showing an old error, instead of waiting on that one.
  if (reported.length > 0 || failed.length > 0) {
    const ids = new Set(reported.flatMap((problem) => problem.activityIds));
    const named = activities.filter((activity) => ids.has(activity.id) || failedIds.has(activity.id) || stale.has(activity.id));

    return result({
      status: "failed",
      message: named.length > 0 ? couldNotRender(named) : `Kyron reported: ${reported.map((problem) => problem.name).join("; ")}.`,
      activityIds: named.map((activity) => activity.id),
    });
  }

  if (waiting.length > 0) {
    const staleWaits = memory.staleWaits + 1;

    return staleWaits >= (sawRendering ? STALE_WAITS_AFTER_RENDERING : STALE_WAITS_WITHOUT_RENDERING)
      ? result(
          {
            status: "failed",
            message: `Kyron still shows an error for ${videoList(waiting)} after this render.`,
            activityIds: waiting.map((activity) => activity.id),
          },
          staleWaits,
        )
      : result(
          { status: "pending", inProgress: false, detail: `${videoList(waiting)} still showed the error from before this render.` },
          staleWaits,
        );
  }

  return result({ status: "done" });
}

// Read in full, with a narrated video whose own status failed. The activity's
// status only says which activities to read in full: it can stay "error"
// while a video renders again or after it rendered. Wait videos have no
// narration and are never rendered, so they do not count.
function renderFailed(activity: KyronRenderActivity): boolean {
  return (activity.videos ?? []).some((video) => video.narrated && isFailedStatus(video.status));
}

// Read in full, with a narrated video whose status is neither ready, failed
// nor empty: Kyron is working on it.
function showsRendering(activity: KyronRenderActivity): boolean {
  return (activity.videos ?? []).some(
    (video) => video.narrated && video.status !== null && video.status !== "ok" && !isFailedStatus(video.status),
  );
}

// Still showing an error the same way a failure is judged (renderFailed);
// from the list status alone when the activity was not read in full.
function stillInError(activity: KyronRenderActivity): boolean {
  return activity.videos ? renderFailed(activity) : isFailedStatus(activity.status);
}

function isFailedStatus(status: string | null): boolean {
  return status !== null && /fail|error/i.test(status);
}

function couldNotRender(activities: KyronRenderActivity[]): string {
  return `Kyron could not render the video${activities.length > 1 ? "s" : ""} for ${videoList(activities)}.`;
}

function videoList(activities: KyronRenderActivity[]): string {
  const names = activities.slice(0, MAX_NAMED_VIDEOS).map((activity) => `"${shorten(activity.name || `Activity ${activity.id}`)}"`);
  const more = activities.length - names.length;

  return more > 0 ? `${names.join(", ")} and ${more} more` : joinNames(names);
}

function joinNames(names: string[]): string {
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "");
}

function shorten(text: string): string {
  const trimmed = text.trim();

  return trimmed.length > MAX_VIDEO_NAME_LENGTH ? `${trimmed.slice(0, MAX_VIDEO_NAME_LENGTH - 1).trimEnd()}…` : trimmed;
}

// The publish check's video problems, with the activities each one names.
function parseVideoProblems(value: unknown): KyronVideoProblem[] {
  return (Array.isArray(value) ? value : []).flatMap((item) => {
    const record = asRecord(item);
    const name = readText(record?.name) ?? "";

    return /video/i.test(name)
      ? [{ name, activityIds: (Array.isArray(record?.activity_ids) ? record.activity_ids : []).flatMap((id) => readId(id) ?? []) }]
      : [];
  });
}

function parseVideoParts(record: Record<string, unknown>): NonNullable<KyronRenderActivity["videos"]> {
  return VIDEO_FIELDS.flatMap((field) => {
    const part = asRecord(record[field]);

    if (!part) {
      return [];
    }

    const scenes = Array.isArray(part.scenes) ? part.scenes : [];

    return [{
      part: field,
      status: readText(part.video_status),
      narrated: scenes.some((scene) => Boolean(plainText(readText(asRecord(scene)?.scene_narration) ?? ""))),
    }];
  });
}

// The rendered narration, from each scene's captions in lesson order.
export async function readKyronCaptions(draftId: number): Promise<string> {
  const data = await readKyronLessonData(draftId);
  const parts: string[] = [];

  for (const activity of data.activities) {
    const lines: string[] = [];

    for (const scene of activity.scenes) {
      // The format's opening and closing pages are not part of the script.
      if (scene.captionsUrl && !isFormatScene(scene.title)) {
        lines.push(await fetchCaptions(scene.captionsUrl));
      }
    }

    if (lines.some(Boolean)) {
      parts.push(`[ACTIVITY ${activity.id}] ${activity.name}\n${lines.filter(Boolean).join("\n")}`);
    }
  }

  return parts.join("\n\n");
}

// The update_lesson_activity arguments for one field. Never asks Kyron to
// regenerate scenes or video; deleting scenes is not possible here.
export function buildActivityUpdate(
  activity: KyronActivity,
  fieldPath: string,
  value: string,
): Record<string, unknown> {
  const sceneMatch = SCENE_FIELD.exec(fieldPath);

  if (sceneMatch) {
    const scene = activity.scenes.find((candidate) => candidate.id === sceneMatch[1]);
    const field = sceneMatch[2] as keyof typeof KYRON_SCENE_FIELDS;

    if (!scene) {
      throw new Error(`Scene ${sceneMatch[1]} is not part of Kyron activity ${activity.id}.`);
    }

    const stored =
      field === "title" ? value : toStoredHtml(value, field === "onScreenText" ? scene.rawText : scene.rawNarration);
    const update: Record<string, unknown> = {
      [scene.part]: { scenes: [{ id: Number(scene.id), [KYRON_SCENE_FIELDS[field]]: stored }] },
    };

    // A lecture's script is the scenes' narration in order; keep it in step.
    if (field === "narration" && INSTRUCTION_TYPES.has(activity.type)) {
      const content = replaceOnce(activity.rawContent, scene.narration, value);

      if (content && content !== activity.rawContent) {
        update.content = content;
      }
    }

    return update;
  }

  switch (fieldPath) {
    case "narration":
      if (activity.scenes.length > 0) {
        throw new Error("Lecture narration is edited scene by scene.");
      }

      return { content: value };
    case "question.prompt":
      return { question: value };
    case "question.rationale":
      return { answer: value };
    case "question.answerKey": {
      const keys = value.split(",").map((key) => key.trim());

      if (activity.responses.length === 0 || activity.responses.some((response) => response.id === null)) {
        throw new Error("This Kyron activity has no answer options to mark.");
      }

      return {
        responses: activity.responses.map((response) => ({
          internal_id: response.id,
          is_correct: keys.includes(String(response.id)),
        })),
      };
    }
    default:
      throw new Error(`${fieldPath} cannot be written to Kyron.`);
  }
}

// Builds the QA snapshot packet; the content source adds the references.
export function mapKyronLesson({
  activities,
  lesson,
  sections,
  vocabulary,
}: KyronLessonData): Omit<LessonPacket, "references"> {
  const mapped = activities.map(mapKyronActivity);

  return {
    lesson: mapLessonContent(lesson, sections),
    activities: vocabulary.length > 0 ? [...mapped, vocabularyActivity(vocabulary)] : mapped,
  };
}

export function mapKyronActivity(kyronActivity: KyronActivity): QaActivity {
  // The format's opening and closing pages are the app's own scenes: QA
  // checks Kyron's content around them, not them.
  const activity = { ...kyronActivity, scenes: kyronActivity.scenes.filter((scene) => !isFormatScene(scene.title)) };
  const question = questionFor(activity);
  const scenes: QaScene[] = activity.scenes.map((scene) => ({
    id: scene.id,
    part: scene.part,
    title: limit(scene.title),
    onScreenText: limit(scene.text),
    narration: limit(scene.narration),
    hasVideo: scene.hasVideo,
    layout: scene.layout,
    avatarStyle: scene.avatarStyle,
    hasImage: scene.hasImage,
    generationFailed: scene.generationFailed,
  }));
  const sceneNarration = activity.scenes.map((scene) => scene.narration).filter(Boolean).join("\n\n");
  const onScreen = activity.scenes
    .map((scene) => [scene.title, scene.text].filter(Boolean).join(": "))
    .filter(Boolean)
    .join("\n");
  const isConversation = activity.type.endsWith("conversation");

  return {
    id: String(activity.id),
    title: limit(activity.name),
    type: activityTypeFor(activity.type, question),
    narration: limit(activity.content || sceneNarration),
    onScreenText: limit(onScreen),
    question,
    tutorGuidance: isConversation ? limit(knowledgeFor(activity)) : null,
    // Scene media links are signed and expire, so none are stored.
    media: activity.scenes.map((scene) => ({
      kind: scene.hasVideo ? "video" : "image",
      description: scene.title || null,
      url: null,
    })),
    scenes,
    readOnlyFields: [
      ...(scenes.length > 0 ? ["narration", "onScreenText"] : []),
      ...(isConversation ? ["tutorGuidance"] : []),
    ],
    kyronType: activity.type,
    ...(activity.sectionId ? { sectionId: String(activity.sectionId) } : {}),
    ...(isConversation ? { learnerTurns: Math.max(1, activity.questionBankSize) } : {}),
  };
}

function mapLessonContent(lesson: KyronLesson, sections: KyronSection[]): QaLessonContent {
  const objectives = [lesson.objective ?? "", ...sections.flatMap((section) => section.objectives)]
    .map((objective) => objective.trim())
    .filter(Boolean);

  return {
    title: limit(lesson.name) ?? `Kyron lesson ${lesson.id}`,
    description: limit(lesson.description),
    audience: limit(lesson.audience),
    learningObjectives: [...new Set(objectives)].map((objective) => limit(objective) ?? objective),
    durationSeconds: lesson.intendedTime,
    assetType: lesson.lessonType,
    sections: sections.map((section) => ({
      id: String(section.id),
      topic: limit(section.topic),
      objectives: section.objectives.map((objective) => limit(objective) ?? objective),
    })),
  };
}

// Vocabulary is checked like an activity so unsupported terms are caught.
function vocabularyActivity(terms: KyronTerm[]): QaActivity {
  return {
    id: VOCABULARY_ACTIVITY_ID,
    title: "Vocabulary",
    type: "other",
    narration: limit(terms.map((term) => `${term.term}: ${term.definition ?? ""}`).join("\n")),
    onScreenText: null,
    question: null,
    tutorGuidance: null,
    media: [],
    terms: terms.map((term) => ({ id: String(term.id), term: term.term, definition: term.definition })),
    readOnlyFields: ["narration"],
  };
}

function activityTypeFor(type: string, question: QaQuestion | null): QaActivityType {
  if (question && question.options.length > 0) {
    return "question";
  }

  if (INSTRUCTION_TYPES.has(type)) {
    return "instruction";
  }

  if (type === "reflection_conversation") {
    return "reflection";
  }

  if (type.endsWith("conversation")) {
    return "conversation";
  }

  return type.includes("scenario") ? "scenario" : "other";
}

// Multiple-choice activities carry options marked correct; conversations
// carry an open question and a model answer the tutor grades against.
function questionFor(activity: KyronActivity): QaQuestion | null {
  if (activity.responses.length >= 2 && activity.responses.every((response) => response.id !== null)) {
    return {
      prompt: limit(activity.question ?? activity.name) ?? "",
      options: activity.responses.map((response) => ({ id: String(response.id), text: limit(response.text) ?? "" })),
      answerKey: activity.responses.filter((response) => response.correct).map((response) => String(response.id)),
      rationale: limit(activity.answer),
    };
  }

  return activity.question
    ? { prompt: limit(activity.question) ?? "", options: [], answerKey: [], rationale: limit(activity.answer) }
    : null;
}

function knowledgeFor(activity: KyronActivity): string {
  return activity.knowledge
    .map((item) =>
      [
        `Targets: ${item.knowledge}`,
        item.misconceptions.length > 0 ? `Misconceptions to address: ${item.misconceptions.join("; ")}` : null,
      ]
        .filter(Boolean)
        .join("\n"),
    )
    .join("\n");
}

async function readCollection(read: KyronToolReader, draftId: number): Promise<{ lessonId: number; status: string }> {
  return parseCollection(await read("get_lesson_collection", { id: draftId }), draftId);
}

function parseCollection(value: unknown, draftId: number | null): { lessonId: number; status: string } {
  const record = asRecord(value);
  const lessonId = readId(asRecord(record?.draft_lesson)?.id);

  if (!record || !lessonId) {
    throw invalid(`${draftId === null ? "the draft" : `draft ${draftId}`} has no draft lesson`);
  }

  return {
    lessonId,
    status: readText(asRecord(record.lesson_collection_status)?.status_type) ?? "unknown",
  };
}

function parseLesson(value: unknown): KyronLesson {
  const record = asRecord(value);
  const id = readId(record?.id);

  if (!record || !id) {
    throw invalid("lesson has no id");
  }

  return {
    id,
    name: readText(record.name) ?? "",
    description: readText(record.description),
    audience: readText(record.audience),
    objective: readText(record.objective),
    intendedTime: typeof record.intended_time === "number" && record.intended_time > 0 ? record.intended_time : null,
    lessonType: readText(record.lesson_type),
  };
}

function parseSections(value: unknown): KyronSection[] {
  const items = asRecord(value)?.lesson_sections;

  if (!Array.isArray(items)) {
    throw invalid("section list is missing");
  }

  return items.flatMap((item, index) => {
    const record = asRecord(item);
    const id = readId(record?.id);

    return record && id
      ? [{
          id,
          position: typeof record.position === "number" ? record.position : index + 1,
          topic: readText(record.topic),
          objectives: readTextList(record.structured_learning_objectives),
        }]
      : [];
  });
}

type ListedActivity = { id: number; name: string; status: string | null; type?: string | null; sectionId?: number };

// The lesson's topics in order and their activities as listed (id, name and
// status, without content), one call per topic. rawSections is the section
// list as Kyron returned it.
async function listActivities(
  read: KyronToolReader,
  lessonId: number,
): Promise<{ sections: KyronSection[]; activities: ListedActivity[]; rawSections: unknown }> {
  const rawSections = await read("list_lesson_sections", { lesson_id: lessonId, per_page: PAGE_SIZE });
  const sections = sortSections(parseSections(rawSections));
  const activities: ListedActivity[] = [];

  for (const section of sections) {
    const listed = parseActivityList(
      await read("list_lesson_activities", { lesson_id: lessonId, lesson_section_id: section.id }),
    );

    activities.push(
      ...listed
        .slice(0, MAX_ACTIVITIES - activities.length)
        .map((activity) => ({ ...activity, sectionId: section.id })),
    );
  }

  return { sections, activities, rawSections };
}

function sortSections(sections: KyronSection[]): KyronSection[] {
  return sections.sort((left, right) => left.position - right.position);
}

function parseActivityList(value: unknown): ListedActivity[] {
  if (!Array.isArray(value)) {
    throw invalid("activity list is missing");
  }

  return value.flatMap((item) => {
    const record = asRecord(item);
    const id = readId(record?.id);

    return id
      ? [{ id, name: readText(record?.name) ?? "", status: readText(record?.status), type: readText(record?.activity_type) }]
      : [];
  });
}

export function parseActivity(value: unknown): KyronActivity {
  const record = asRecord(value);
  const id = readId(record?.id);

  if (!record || !id) {
    throw invalid("activity has no id");
  }

  const rawContent = readText(record.content) ?? "";

  return {
    id,
    name: readText(record.name) ?? "",
    type: readText(record.activity_type) ?? "unknown",
    content: plainText(rawContent),
    rawContent,
    question: readText(record.question),
    answer: readText(record.answer),
    responses: (Array.isArray(record.responses) ? record.responses : []).flatMap((item) => {
      const response = asRecord(item);
      const text = readText(response?.answer) ?? readText(response?.response);

      return text
        ? [{ id: readId(response?.internal_id) ?? readId(response?.id), text, correct: response?.is_correct === true }]
        : [];
    }),
    knowledge: (Array.isArray(record.knowledge_and_misconceptions) ? record.knowledge_and_misconceptions : []).flatMap(
      (item) => {
        const entry = asRecord(item);
        const knowledge = readText(entry?.knowledge);

        return knowledge ? [{ knowledge, misconceptions: readTextList(entry?.misconceptions) }] : [];
      },
    ),
    scenes: VIDEO_FIELDS.flatMap((field) => parseScenes(field, asRecord(record[field])?.scenes)),
    sectionId: readId(record.lesson_section_id),
    questionBankSize: readTextList(record.question_bank).length,
  };
}

function parseScenes(part: string, value: unknown): KyronScene[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .flatMap((item) => {
      const scene = asRecord(item);
      const id = readId(scene?.id);

      if (!scene || !id) {
        return [];
      }

      const rawText = readText(scene.scene_text) ?? "";
      const rawNarration = readText(scene.scene_narration) ?? "";

      return [{
        order: typeof scene.scene_order === "number" ? scene.scene_order : 0,
        scene: {
          id: String(id),
          part,
          title: plainText(readText(scene.scene_title) ?? ""),
          text: plainText(rawText),
          narration: plainText(rawNarration),
          rawText,
          rawNarration,
          hasVideo: Boolean(readText(scene.scene_video_url)),
          captionsUrl: readText(scene.scene_captions_vtt_url),
          layout: readText(scene.scene_layout),
          avatarStyle: readText(scene.avatar_style),
          hasImage: Boolean(readText(scene.scene_image_url)),
          generationFailed:
            isFailedStatus(readText(scene.scene_generation_status)) || isFailedStatus(readText(scene.scene_preview_status)),
        },
      }];
    })
    .sort((left, right) => left.order - right.order)
    .map((item) => item.scene);
}

function parseVocabulary(value: unknown): KyronTerm[] {
  const items = Array.isArray(value) ? value : asRecord(value)?.vocabulary_items;

  if (!Array.isArray(items)) {
    throw invalid("vocabulary list is missing");
  }

  return items.flatMap((item) => {
    const record = asRecord(item);
    const id = readId(record?.id);
    const term = readText(record?.term);

    return id && term ? [{ id, term, definition: readText(record?.definition) }] : [];
  });
}

// A dropped connection, a timeout, a busy server (429) or a server error is
// worth another try; any other refusal (an expired or missing link) is not.
async function fetchCaptions(url: string): Promise<string> {
  let response: Response;
  let body: string;

  try {
    response = await fetch(url, { signal: AbortSignal.timeout(CAPTIONS_TIMEOUT_MS) });
    body = response.ok ? await response.text() : "";
  } catch {
    // The error itself is not kept: it could carry the signed link.
    throw new KyronMcpError("KYRON_MCP_UNAVAILABLE", "Kyron captions could not be downloaded (network error or timeout).", true);
  }

  if (!response.ok) {
    throw new KyronMcpError(
      "KYRON_MCP_UNAVAILABLE",
      `Kyron captions could not be downloaded (HTTP ${response.status}).`,
      response.status === 429 || response.status >= 500,
    );
  }

  return captionText(body);
}

// WebVTT to plain text: cue text only, without timings, numbers or tags.
export function captionText(vtt: string): string {
  return vtt
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && line !== "WEBVTT" && !line.includes("-->") && !/^\d+$/.test(line) && !line.startsWith("NOTE"))
    .map((line) => line.replace(/<[^>]+>/g, "").trim())
    .filter(Boolean)
    .join(" ");
}

function parseLockVersion(value: unknown): number {
  const lockVersion = asRecord(value)?.lock_version;

  if (typeof lockVersion !== "number") {
    throw invalid("lock version is missing");
  }

  return lockVersion;
}

// Kyron stores scene text as HTML; edits keep paragraphs or bullet lists.
function toStoredHtml(value: string, original: string): string {
  const lines = value.split("\n").map((line) => line.trim()).filter(Boolean);

  if (/<li[\s>]/i.test(original)) {
    return `<ul>${lines.map((line) => `<li>${escapeHtml(line.replace(/^[-•]\s*/, ""))}</li>`).join("")}</ul>`;
  }

  if (/<p[\s>]/i.test(original)) {
    return lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("");
  }

  return value;
}

// Scene text arrives as HTML; checks and versions work on plain text.
function plainText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|li|h\d|div)>/gi, "\n")
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
    .replace(/&amp;/g, "&")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function activityNumber(activityId: string): number {
  const id = Number(activityId);

  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new Error(`"${activityId}" is not a Kyron activity.`);
  }

  return id;
}

function limit(value: string | null): string | null {
  const text = value?.trim();

  return text ? text.slice(0, MAX_FIELD_LENGTH) : null;
}

function readId(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

function readText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function readTextList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && Boolean(item.trim()))
    : [];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function invalid(detail: string): KyronMcpError {
  return new KyronMcpError("KYRON_INVALID_RESPONSE", `Kyron returned an unexpected response: ${detail}.`);
}
