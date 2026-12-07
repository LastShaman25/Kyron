import "server-only";

import type { KyronCourseReview, QaActivity, QaScene } from "@/types/api";

import {
  layoutChoices,
  layoutLabel,
  type LayoutProblem,
  sceneLayoutProblems,
  type TemplatePageProblem,
  templatePageProblems,
} from "../scene-layouts";
import { readActivityField } from "../snapshot";
import { lessonTerms, nearDuplicate, teachingProblem } from "../teaching-content";
import { truncate } from "./lesson-text";
import type {
  CheckDraft,
  EvaluationInput,
  EvaluationOutput,
  FindingDraft,
} from "./types";

const PLACEHOLDER_PATTERN =
  /\b(TODO|TBD|FIXME|lorem ipsum)\b|\[(insert|add|placeholder)[^\]]*\]|\{\{[^}]*\}\}|\bXXX\b/i;
const ACTIVITY_TEXT_FIELDS = [
  "narration",
  "onScreenText",
  "tutorGuidance",
  "question.prompt",
  "question.rationale",
] as const;
// Fields joined from the scenes; with scenes, each scene is checked instead.
const JOINED_FIELDS = new Set<string>(["narration", "onScreenText"]);
const SCENE_TEXT_FIELDS = ["narration", "onScreenText", "title"] as const;

// Text that is not real language: test strings, keyboard runs, letter runs.
const TEST_TEXT =
  /^(test(ing)?( test(ing)?)*|asdf|abc|xyz|blah( blah)*|foo( bar)?|sample text|(your )?text here)$/;
const KEYBOARD_RUN = /asdf|qwer|zxcv|hjkl/;
const ONE_LETTER_REPEATED = /^([a-z])\1{3,}$/;
const QUOTED = /"[^"]*"|\u201c[^\u201d]*\u201d|`[^`]*`/g;

// Exact rules that need no model. Always runs on the whole lesson.
export async function evaluateStructure({
  snapshot,
}: EvaluationInput): Promise<EvaluationOutput> {
  const checks: CheckDraft[] = [];
  const findings: FindingDraft[] = [];
  // The lesson's subject as its title, objectives and topics name it.
  const subject = [
    snapshot.lesson.title,
    ...snapshot.lesson.learningObjectives,
    ...(snapshot.lesson.sections ?? []).map((section) => section.topic),
  ];

  // Slides the course's theme cannot draw, and the template's pages: from the
  // review copy, which keeps the template's pages and the theme's layouts.
  const slideProblems = findSlideProblems(snapshot.review);

  for (const activity of snapshot.activities) {
    const missing = snapshot.missingFields.filter(
      (field) => field.activityId === activity.id,
    );
    const placeholders = findUnfinishedText(activity);
    const integrityProblems = findQuestionProblems(activity);
    const activitySlides = slideProblems.filter((problem) => problem.activityId === activity.id);
    const setupProblems = [...findSceneSetupProblems(activity), ...activitySlides];
    const setupKnown = activitySlides.length > 0 || (activity.scenes ?? []).some((scene) => scene.layout !== undefined);
    // Not the activity's title: a Kyron conversation is named after its
    // question, which would make the whole question look like subject words.
    const teaching = findTeachingProblems(activity, lessonTerms(subject));

    checks.push(
      check("structure.required-fields", activity.id, missing.length === 0 ? "pass" : "fail",
        missing.length === 0
          ? "Required content is present."
          : `Missing: ${missing.map((field) => field.field).join(", ")}.`),
      check("structure.no-placeholders", activity.id, placeholders.length === 0 ? "pass" : "fail",
        placeholders.length === 0
          ? "No placeholder or nonsense text found."
          : `Placeholder or nonsense text in ${placeholders.map((item) => item.fieldPath).join(", ")}.`),
      check(
        "structure.question-integrity",
        activity.id,
        !activity.question || activity.question.options.length === 0
          ? "not_applicable"
          : integrityProblems.length === 0
            ? "pass"
            : "fail",
        integrityProblems[0]?.message ?? "Question structure is valid.",
      ),
      check(
        "structure.scene-setup",
        activity.id,
        !setupKnown ? "not_applicable" : setupProblems.length === 0 ? "pass" : "fail",
        setupProblems[0]?.message ?? "Every scene is generated and set up for its layout.",
      ),
      check(
        "structure.teaching-content",
        activity.id,
        teaching.checked === 0 ? "not_applicable" : teaching.problems.length === 0 ? "pass" : "fail",
        teaching.checked === 0
          ? "No narration, on-screen text or question text to check."
          : teaching.problems.length === 0
            ? "The text teaches the topic in the course's own words."
            : `${teaching.problems[0].rationale}${teaching.problems.length > 1 ? ` (and ${teaching.problems.length - 1} more)` : ""}`,
      ),
    );

    findings.push(
      ...missing.map((field) =>
        finding({
          criterionId: "structure.required-fields",
          activityId: activity.id,
          fieldPath: field.field,
          severity: "major",
          observedText: null,
          expectedBehavior: `The ${activity.type} activity needs ${field.field}.`,
          rationale: `The imported lesson has no ${field.field} for this activity, so it cannot be checked or delivered.`,
          quote: `Missing field: ${field.field}`,
        }),
      ),
      ...placeholders.map((item) =>
        finding({
          criterionId: "structure.no-placeholders",
          activityId: activity.id,
          fieldPath: item.fieldPath,
          severity: "major",
          observedText: item.text,
          expectedBehavior: item.nonsense
            ? "Real instructional text that fits the scene and the lesson."
            : "Finished learner-facing text with no template placeholders.",
          rationale: item.nonsense
            ? `"${item.match}" is not real text; learners would ${item.spoken ? "hear" : "see"} it.`
            : `"${item.match}" looks like unfinished template text.`,
          quote: item.match,
        }),
      ),
      ...integrityProblems.map((problem) =>
        finding({
          criterionId: "structure.question-integrity",
          activityId: activity.id,
          fieldPath: problem.fieldPath,
          severity: problem.severity,
          observedText: problem.observed,
          expectedBehavior: problem.expected,
          rationale: problem.message,
          quote: problem.observed ?? problem.message,
        }),
      ),
      ...setupProblems.map((problem) => ({
        ...finding({
          criterionId: "structure.scene-setup",
          activityId: activity.id,
          fieldPath: problem.fieldPath ?? `scenes.${problem.sceneId}.${problem.field}`,
          severity: problem.severity,
          observedText: null,
          expectedBehavior: problem.expected,
          rationale: `${problem.label}: ${problem.message}`,
          quote: `${problem.label}: ${problem.message}`,
        }),
        // QA cannot add pictures, set layouts or regenerate scenes (that would
        // render), so such a problem is listed as not fixed by QA and left for
        // the person's check of the content and scenes. A blank text slide
        // only needs text, which QA writes itself.
        ...(problem.escalation
          ? { escalationReason: `${problem.label}: ${problem.message} ${problem.escalation}` }
          : {}),
      })),
      // QA rewrites these itself, so no escalation reason.
      ...teaching.problems.map((problem) =>
        finding({
          criterionId: "structure.teaching-content",
          activityId: activity.id,
          fieldPath: problem.fieldPath,
          // Filler and talk about the source block; a likely repeat is minor.
          severity: problem.repeat ? "minor" : "major",
          observedText: truncate(problem.text, 400),
          expectedBehavior: problem.expected,
          rationale: problem.rationale,
          quote: truncate(problem.text, 400),
        }),
      ),
    );
  }

  return { checks, findings, usage: [] };
}

// What a scene's slide shows, by its Kyron layout: a picture ("image_left",
// "image_full", and the older "image_info" and "full_bleed_image") or text
// ("text_left", "text_center", "text_bottom", "text_info"). Other layouts,
// such as the title slide ("intro"), need neither.
function layoutFamily(layout: string): "picture" | "text" | null {
  if (layout.includes("image") || layout.includes("bleed")) {
    return "picture";
  }

  return layout.startsWith("text_") ? "text" : null;
}

type SceneSetupProblem = {
  sceneId: string;
  // Instead of the scene's field: a template page that is missing.
  fieldPath?: string;
  // "Scene N (title)", numbered as the review page shows the scenes.
  label: string;
  // The field the finding names: the scene's setup, which QA cannot change,
  // or its on-screen text, which QA can write.
  field: "setup" | "onScreenText";
  severity: FindingDraft["severity"];
  message: string;
  expected: string;
  // What the person does in Kyron when QA cannot fix it; null when QA can.
  escalation: string | null;
};

const LEFT_FOR_PERSON = "so this is left for your check of the content and scenes.";

// Each scene's setup as Kyron generated it: generated at all, with a slide
// layout, a picture on a picture slide, text on a text slide (blank text
// slides go with Kyron failing to make the scene's avatar video), and
// something to say or show. Waiting videos are silent by design, so they need
// no text. Scenes read before the setup was recorded are skipped.
function findSceneSetupProblems(activity: QaActivity): SceneSetupProblem[] {
  return (activity.scenes ?? []).flatMap((scene, index): SceneSetupProblem[] => {
    if (scene.layout === undefined) {
      return [];
    }

    const problem = (details: Omit<SceneSetupProblem, "sceneId" | "label">): SceneSetupProblem[] => [
      { sceneId: scene.id, label: sceneLabel(scene, index), ...details },
    ];
    const waiting = scene.part.endsWith("wait_video");

    const blankTextSlide =
      typeof scene.layout === "string" && layoutFamily(scene.layout) === "text" && !waiting && !scene.onScreenText?.trim();
    const blankSlideProblem = (): SceneSetupProblem[] =>
      problem({
        field: "onScreenText",
        severity: "major",
        message: "This scene is a text slide with no text on it, so the slide would be blank and Kyron may fail to generate the scene.",
        expected: "On-screen text for a text slide.",
        escalation: null,
      });

    if (scene.generationFailed) {
      return [
        ...problem({
          field: "setup",
          severity: "major",
          message: "Kyron did not finish generating this scene, so it cannot render.",
          expected: "A scene Kyron generated without errors.",
          escalation: `Regenerate the scene in Kyron. QA cannot regenerate scenes, ${LEFT_FOR_PERSON}`,
        }),
        // A blank text slide is a likely cause: QA can give it its text before
        // the scene is regenerated.
        ...(blankTextSlide ? blankSlideProblem() : []),
      ];
    }

    // A silent waiting video may have no slide; every other scene needs one.
    if (scene.layout === null && !waiting) {
      return problem({
        field: "setup",
        severity: "major",
        message: "Kyron did not give this scene a slide layout, so it may render without a slide.",
        expected: "A slide layout for every scene.",
        escalation: `Regenerate the scene in Kyron. QA cannot set layouts or regenerate scenes, ${LEFT_FOR_PERSON}`,
      });
    }

    const family = scene.layout === null ? null : layoutFamily(scene.layout);

    if (family === "picture" && !scene.hasImage) {
      return problem({
        field: "setup",
        severity: "major",
        message: "This scene's layout shows a picture, but the scene has none, so the video would show an empty frame.",
        expected: "A picture for a scene whose layout shows one.",
        escalation: `Regenerate the scene's picture in Kyron. QA cannot add pictures, ${LEFT_FOR_PERSON}`,
      });
    }

    if (family === "text" && blankTextSlide) {
      return blankSlideProblem();
    }

    if (!waiting && !scene.narration && !scene.onScreenText) {
      return problem({
        field: "setup",
        severity: "minor",
        message: "This scene has neither narration nor on-screen text.",
        expected: "Narration or on-screen text for every scene.",
        escalation: null,
      });
    }

    return [];
  });
}

type SlideProblem = SceneSetupProblem & { activityId: string };

const TEMPLATE_PAGE_REPAIR =
  "QA adds and repairs the template's pages at the start of each check and again before rendering, and holds the render if a page still cannot be drawn; this one could not be fixed during this check, so run QA again.";

// Scenes in a layout the course's theme cannot draw (Kyron fails the whole
// video), and the CPE/Stevens template's opening and closing pages: in the
// course, full-frame, with their picture. Read from the review copy, which
// keeps the template's pages. The template's pages need no list of the
// theme's layouts; other scenes are judged only when the list was read.
// Each kind of problem has its own field, so two problems of one scene stay
// two findings.
function findSlideProblems(review: KyronCourseReview | undefined): SlideProblem[] {
  if (!review) {
    return [];
  }

  const choices = review.themeLayouts?.length ? layoutChoices(review.themeLayouts) : "";
  const layouts = sceneLayoutProblems(review).map((problem: LayoutProblem): SlideProblem => ({
    activityId: problem.activityId,
    sceneId: problem.sceneId,
    fieldPath: `scenes.${problem.sceneId}.layout`,
    label: problem.formatPage ? `The template's ${problem.formatPage} page` : problem.sceneLabel,
    field: "setup",
    severity: "major",
    message: `This scene uses the "${layoutLabel(problem.layout)}" layout, which this course's theme cannot draw, so Kyron would fail to render the activity's video.`,
    expected: `A layout this theme offers: ${choices}.`,
    escalation: `Pick one of the theme's layouts for this scene in Kyron Studio (${choices}). QA does not change the layouts of scenes it did not add, nor its own pages while the course is not in the template's theme, ${LEFT_FOR_PERSON}`,
  }));
  const pages = templatePageProblems(review).flatMap((problem: TemplatePageProblem): SlideProblem[] => {
    // A course with no lecture video has no place for it: the run's template
    // step says so.
    if (!problem.activityId) {
      return [];
    }

    const base = {
      activityId: problem.activityId,
      label: `The template's ${problem.page} page`,
      field: "setup" as const,
      severity: "major" as const,
      escalation: TEMPLATE_PAGE_REPAIR,
    };

    switch (problem.kind) {
      case "missing":
        return [
          {
            ...base,
            sceneId: "",
            fieldPath: `template.${problem.page}`,
            message: `It is not in the course; it belongs at the ${problem.page === "opening" ? "start" : "end"} of "${problem.activityName}".`,
            expected: `The template's ${problem.page} page at the ${problem.page === "opening" ? "start" : "end"} of the course.`,
          },
        ];
      case "layout":
        return [
          {
            ...base,
            sceneId: problem.sceneId ?? "",
            fieldPath: `scenes.${problem.sceneId}.layout`,
            message: problem.layout
              ? `It uses the "${layoutLabel(problem.layout)}" layout instead of Full Image, which the template's theme may not draw, so Kyron could fail to render the activity's video.`
              : "It has no layout, so Kyron could fail to render the activity's video.",
            expected: "The template's page in the Full Image layout.",
          },
        ];
      case "picture":
        return [
          {
            ...base,
            sceneId: problem.sceneId ?? "",
            message: "It has no picture, so the video would show an empty frame.",
            expected: "The template's page with its picture.",
          },
        ];
    }
  });

  return [...layouts, ...pages];
}

// "Scene N (title)", numbered as the review page shows the scenes.
function sceneLabel(scene: QaScene, index: number): string {
  return `Scene ${index + 1}${scene.title ? ` (${scene.title})` : ""}`;
}

type TeachingIssue = {
  fieldPath: string;
  text: string;
  rationale: string;
  expected: string;
  // A likely repeat of an earlier scene, rather than filler.
  repeat?: boolean;
};

const SCENE_NARRATION_EXPECTED = "Narration that teaches the scene's topic (its title and slide) in the course's own words.";

// Learner-facing text that teaches nothing: lines that only say what the
// course or its subject is, talk to learners about the reference or source,
// and scenes that repeat an earlier scene of the activity. QA's own fixes once
// wrote such lines over real narration (Dec 2026), so every lesson is checked.
// The format's opening and closing pages never reach the snapshot
// (mapKyronActivity drops them), so their welcome lines are not checked.
// Fields the source derives itself (a vocabulary list) are left alone.
function findTeachingProblems(
  activity: QaActivity,
  terms: ReadonlySet<string>,
): { checked: number; problems: TeachingIssue[] } {
  const scenes = activity.scenes ?? [];
  const readOnly = new Set(activity.readOnlyFields ?? []);
  const problems: TeachingIssue[] = [];
  let checked = 0;

  // Returns whether the text has a problem, and records it.
  const inspect = (fieldPath: string, subject: string, expected: string): boolean => {
    const text = readActivityField(activity, fieldPath);

    if (!text?.trim() || readOnly.has(fieldPath)) {
      return false;
    }

    checked += 1;

    const problem = teachingProblem(text, terms);

    if (problem) {
      const quoted = `"${truncate(text.trim(), 300)}"`;

      problems.push({
        fieldPath,
        text,
        expected,
        rationale:
          problem === "source_talk"
            ? `${subject} tells learners about the reference or the source: ${quoted}`
            : `${subject} only talks about the course or its subject instead of teaching: ${quoted}`,
      });
    }

    return problem !== null;
  };

  scenes.forEach((scene, index) => {
    const label = sceneLabel(scene, index);
    const fieldPath = `scenes.${scene.id}.narration`;
    const filler = inspect(fieldPath, label, SCENE_NARRATION_EXPECTED);
    // One finding per field: filler is named as filler, even when repeated.
    const earlier = filler || readOnly.has(fieldPath) ? -1 : repeatedScene(scenes, index, terms);

    if (earlier >= 0) {
      problems.push({
        fieldPath,
        text: scene.narration ?? "",
        expected: SCENE_NARRATION_EXPECTED,
        rationale: `${label} nearly repeats ${lowerFirst(sceneLabel(scenes[earlier], earlier))}.`,
        repeat: true,
      });
    }

    inspect(
      `scenes.${scene.id}.onScreenText`,
      `The on-screen text of ${lowerFirst(label)}`,
      "On-screen text that teaches the scene's topic in the course's own words.",
    );
  });

  // With scenes, the activity's narration and on-screen text are the scenes'
  // joined text, already checked scene by scene.
  if (scenes.length === 0) {
    inspect("narration", "The narration", "Narration that teaches the activity's topic in the course's own words.");
    inspect("onScreenText", "The on-screen text", "On-screen text that teaches the activity's topic in the course's own words.");
  }

  inspect("question.prompt", "The question", "A question about the lesson's topic, in the course's own words.");
  inspect(
    "question.rationale",
    "The answer explanation",
    "An explanation that teaches why the answer is right, in the course's own words.",
  );

  return { checked, problems };
}

// The earlier scene of the activity whose narration this scene's narration
// nearly repeats, or -1.
function repeatedScene(scenes: QaScene[], index: number, terms: ReadonlySet<string>): number {
  const narration = scenes[index].narration?.trim();

  return narration
    ? scenes.findIndex(
        (other, otherIndex) => otherIndex < index && nearDuplicate(narration, other.narration ?? "", undefined, terms),
      )
    : -1;
}

function lowerFirst(text: string): string {
  return `${text.charAt(0).toLowerCase()}${text.slice(1)}`;
}

// Placeholders and nonsense in learner-facing text, one per field. Kyron
// lessons are checked scene by scene so the finding names the exact scene.
function findUnfinishedText(activity: QaActivity) {
  const scenes = activity.scenes ?? [];
  const fieldPaths = [
    ...ACTIVITY_TEXT_FIELDS.filter((fieldPath) => scenes.length === 0 || !JOINED_FIELDS.has(fieldPath)),
    ...scenes.flatMap((scene) => SCENE_TEXT_FIELDS.map((field) => `scenes.${scene.id}.${field}`)),
  ];

  return fieldPaths.flatMap((fieldPath) => {
    const text = readActivityField(activity, fieldPath);

    if (!text) {
      return [];
    }

    const spoken = fieldPath.endsWith("narration");
    const placeholder = text.match(PLACEHOLDER_PATTERN)?.[0] ?? null;
    const match = placeholder ?? nonsenseIn(text, spoken);

    return match
      ? [{ fieldPath, text: truncate(text, 400), match, nonsense: placeholder === null, spoken }]
      : [];
  });
}

// Returns the offending text when a field is not real language: a stock test
// string, spoken narration with no words, or a field where at least half the
// words are letter runs ("abcdef", "cdefgab"), keyboard runs ("asdf") or one
// letter repeated ("aaaa"). Quoted text and capitalised labels such as ABCD
// are left alone, since a lesson can legitimately show them.
export function nonsenseIn(text: string, spoken: boolean): string | null {
  const trimmed = text.trim();

  if (!trimmed) {
    return null;
  }

  if (TEST_TEXT.test(trimmed.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim())) {
    return trimmed;
  }

  if (spoken && !/[a-z]/i.test(trimmed)) {
    return trimmed;
  }

  const words = trimmed.replace(QUOTED, " ").match(/[A-Za-z]+/g) ?? [];
  const single = spoken && words.length === 1;
  const nonsense = words.filter((word) => (single || word !== word.toUpperCase()) && isNonsenseWord(word));

  return nonsense.length > 0 && nonsense.length * 2 >= words.length ? nonsense.join(" ") : null;
}

function isNonsenseWord(word: string): boolean {
  const lower = word.toLowerCase();

  return hasAlphabetRun(lower, 4) || KEYBOARD_RUN.test(lower) || ONE_LETTER_REPEATED.test(lower);
}

// Four or more letters in alphabet order, as in "abcd"; real words have at most three ("first").
function hasAlphabetRun(word: string, length: number): boolean {
  let run = 1;

  for (let index = 1; index < word.length; index += 1) {
    run = word.charCodeAt(index) === word.charCodeAt(index - 1) + 1 ? run + 1 : 1;

    if (run >= length) {
      return true;
    }
  }

  return false;
}

function findQuestionProblems(activity: QaActivity) {
  const question = activity.question;
  const problems: Array<{
    fieldPath: string;
    severity: "critical" | "major";
    message: string;
    observed: string | null;
    expected: string;
  }> = [];

  if (!question || question.options.length === 0) {
    return problems;
  }

  const optionIds = question.options.map((option) => option.id);
  const optionTexts = question.options.map((option) => option.text.trim().toLowerCase());

  if (question.options.length < 2) {
    problems.push({
      fieldPath: "question.prompt",
      severity: "major",
      message: "A multiple-choice question needs at least two options.",
      observed: `${question.options.length} option`,
      expected: "Two or more distinct options.",
    });
  }

  if (optionTexts.some((text) => !text)) {
    problems.push({
      fieldPath: "question.prompt",
      severity: "major",
      message: "One or more answer options are empty.",
      observed: null,
      expected: "Every option has text.",
    });
  }

  if (new Set(optionTexts).size !== optionTexts.length || new Set(optionIds).size !== optionIds.length) {
    problems.push({
      fieldPath: "question.prompt",
      severity: "major",
      message: "Two answer options are identical.",
      observed: question.options.map((option) => `${option.id}: ${option.text}`).join(" | "),
      expected: "Distinct options with unique ids.",
    });
  }

  const unknownKeys = question.answerKey.filter((key) => !optionIds.includes(key));

  if (unknownKeys.length > 0) {
    problems.push({
      fieldPath: "question.answerKey",
      severity: "critical",
      message: `The answer key names options that do not exist: ${unknownKeys.join(", ")}.`,
      observed: question.answerKey.join(", "),
      expected: `Answer key entries from: ${optionIds.join(", ")}.`,
    });
  }

  return problems;
}

function check(
  criterionId: string,
  activityId: string,
  status: CheckDraft["status"],
  summary: string,
): CheckDraft {
  return { criterionId, evaluator: "structural", activityId, status, summary };
}

function finding({
  activityId,
  criterionId,
  expectedBehavior,
  fieldPath,
  observedText,
  quote,
  rationale,
  severity,
}: {
  activityId: string;
  criterionId: string;
  expectedBehavior: string;
  fieldPath: string;
  observedText: string | null;
  quote: string;
  rationale: string;
  severity: FindingDraft["severity"];
}): FindingDraft {
  return {
    criterionId,
    evaluator: "structural",
    activityId,
    fieldPath,
    severity,
    observedText,
    expectedBehavior,
    rationale,
    evidence: [{ kind: "rule", label: criterionId, quote }],
    retest: "Re-run the structural rules on this activity.",
  };
}
