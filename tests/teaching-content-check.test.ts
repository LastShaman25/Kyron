import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/server/qa/repository", () => ({
  getRubricApproval: async () => null,
  saveRubricApproval: async () => undefined,
}));

import {
  ODE_LESSON_TITLE,
  ODE_OBJECTIVE,
  ORDINARY_WORD_USES,
  ORIGINAL_NARRATION,
  QA_FILLER,
} from "./fixtures/filler-narration";
import { evaluateStructure } from "@/server/qa/evaluators/structural";
import {
  FORMAT_CLOSING_TITLE,
  FORMAT_OPENING_TITLE,
  type KyronActivity,
  type KyronScene,
  mapKyronActivity,
} from "@/server/qa/kyron-lesson";
import { criterionById, getRubricPack, RUBRIC_VERSION } from "@/server/qa/rubrics";
import { computeOutcome, mergeEvaluation } from "@/server/qa/run-records";
import { buildSnapshot } from "@/server/qa/snapshot";
import { lessonTerms, teachingProblem } from "@/server/qa/teaching-content";
import type { StoredQaRun } from "@/server/qa/types";
import type { QaActivity, QaLessonContent, QaRubricPack, QaScene } from "@/types/api";

const rubric = { criteria: [] } as unknown as QaRubricPack;
const ODE_LESSON: QaLessonContent = {
  title: ODE_LESSON_TITLE,
  description: null,
  audience: "Sophomores",
  learningObjectives: [ODE_OBJECTIVE],
  durationSeconds: 300,
  assetType: "lesson",
};
const SCENE_EXPECTED = "Narration that teaches the scene's topic (its title and slide) in the course's own words.";

function scene(id: string, title: string | null, narration: string | null, setup: Partial<QaScene> = {}): QaScene {
  return { id, part: "lecture_video", title, onScreenText: null, narration, hasVideo: false, ...setup };
}

// A Kyron lecture: its narration and on-screen text are the scenes' joined text.
function lecture(id: string, scenes: QaScene[], title = "Rates of change"): QaActivity {
  return {
    id,
    title,
    type: "instruction",
    narration: scenes.map((item) => item.narration).filter(Boolean).join("\n\n") || null,
    onScreenText: null,
    question: null,
    tutorGuidance: null,
    media: [],
    scenes,
    readOnlyFields: ["narration", "onScreenText"],
  };
}

async function evaluate(activities: QaActivity[], lesson: QaLessonContent = ODE_LESSON) {
  const snapshot = buildSnapshot({ createdBy: "t", lessonId: "l", packet: { lesson, activities, references: [] }, source: "kyron_mcp" });

  return evaluateStructure({ snapshot, rubric, activityIds: null });
}

function teachingFindings(result: Awaited<ReturnType<typeof evaluate>>) {
  return result.findings.filter((finding) => finding.criterionId === "structure.teaching-content");
}

function teachingCheck(result: Awaited<ReturnType<typeof evaluate>>, activityId: string) {
  return result.checks.find((check) => check.criterionId === "structure.teaching-content" && check.activityId === activityId);
}

describe("QA's teaching-content check", () => {
  it("flags the ODE filler at the exact scene as a major finding QA fixes itself", async () => {
    const output = await evaluate([
      lecture("ode", [
        scene("s1", "Difference Quotient", ORIGINAL_NARRATION[0]),
        scene("s2", "Derivative Limit", ORIGINAL_NARRATION[1]),
        scene("s3", "Instantaneous Rate", QA_FILLER[0]),
      ]),
    ]);

    expect(teachingFindings(output)).toEqual([
      expect.objectContaining({
        evaluator: "structural",
        activityId: "ode",
        fieldPath: "scenes.s3.narration",
        severity: "major",
        observedText: QA_FILLER[0],
        expectedBehavior: SCENE_EXPECTED,
        rationale:
          'Scene 3 (Instantaneous Rate) only talks about the course or its subject instead of teaching: "This course introduces ODEs, its stated subject."',
      }),
    ]);
    expect(teachingFindings(output)[0]).not.toHaveProperty("escalationReason");
    expect(teachingCheck(output, "ode")?.status).toBe("fail");

    // QA's fix agent gets it, not the person.
    const run = mergeEvaluation({ checks: [], findings: [] } as unknown as StoredQaRun, {
      evaluator: "structural",
      output,
      scope: null,
      snapshotId: "snap-1",
    });

    expect(run.findings.find((finding) => finding.criterionId === "structure.teaching-content")).toMatchObject({
      status: "open",
      proposalAttempted: false,
      escalationReason: null,
    });

    // Real narration back in the scene: the re-check no longer reports it.
    const fixed = await evaluate([
      lecture("ode", [
        scene("s1", "Difference Quotient", ORIGINAL_NARRATION[0]),
        scene("s2", "Derivative Limit", ORIGINAL_NARRATION[1]),
        scene("s3", "Instantaneous Rate", ORIGINAL_NARRATION[2]),
      ]),
    ]);
    const after = mergeEvaluation(run, { evaluator: "structural", output: fixed, scope: null, snapshotId: "snap-2" });

    expect(after.findings.find((finding) => finding.criterionId === "structure.teaching-content")?.status).toBe("fixed");
  });

  it("catches every line of filler QA wrote, in narration and on screen", async () => {
    const output = await evaluate(
      QA_FILLER.map((text, index) => lecture(`a${index}`, [scene(`n${index}`, null, text), scene(`t${index}`, "Key idea", null, { onScreenText: text })])),
    );
    const found = teachingFindings(output);

    expect(found.map((finding) => [finding.activityId, finding.fieldPath, finding.severity])).toEqual(
      QA_FILLER.flatMap((_, index) => [
        [`a${index}`, `scenes.n${index}.narration`, "major"],
        [`a${index}`, `scenes.t${index}.onScreenText`, "major"],
      ]),
    );
    // Talk about the source is named as that.
    expect(found.find((finding) => finding.fieldPath === "scenes.n5.narration")?.rationale).toBe(
      'Scene 1 tells learners about the reference or the source: "This course introduces ODEs, the subject named in the reference."',
    );
    expect(found.find((finding) => finding.fieldPath === "scenes.t1.onScreenText")?.rationale).toBe(
      'The on-screen text of scene 2 (Key idea) only talks about the course or its subject instead of teaching: "This lesson introduces ODEs, the subject of the course."',
    );
  });

  it("never flags the real narration QA replaced, or sources and references in their ordinary sense", async () => {
    const output = await evaluate([
      lecture("ode", ORIGINAL_NARRATION.map((text, index) => scene(`s${index}`, `Part ${index + 1}`, text))),
      lecture("words", ORDINARY_WORD_USES.map((text, index) => scene(`w${index}`, null, text))),
    ]);

    expect(teachingFindings(output)).toEqual([]);
    expect(teachingCheck(output, "ode")?.status).toBe("pass");
    expect(teachingCheck(output, "words")?.status).toBe("pass");
  });

  it("flags a scene that nearly repeats an earlier scene of the same activity", async () => {
    const said = "The derivative dT/dt measures how fast the drink's temperature changes at one instant.";
    const output = await evaluate([
      lecture("ode", [
        scene("s1", "Average Change", ORIGINAL_NARRATION[0]),
        scene("s2", "Difference Quotient", said),
        scene("s3", "Derivative Limit", "At one instant, the derivative dT/dt measures how fast the temperature of the drink changes."),
      ]),
      // Another activity may say the same thing again, as a summary does.
      lecture("summary", [scene("r1", "Recap", said)]),
    ]);

    expect(teachingFindings(output).map((finding) => [finding.activityId, finding.fieldPath, finding.severity, finding.rationale])).toEqual([
      // A likely repeat is minor: it never holds the course back.
      ["ode", "scenes.s3.narration", "minor", "Scene 3 (Derivative Limit) nearly repeats scene 2 (Difference Quotient)."],
    ]);
    expect(teachingFindings(output)[0].expectedBehavior).toBe(SCENE_EXPECTED);
  });

  it("names repeated filler once, as filler", async () => {
    const output = await evaluate([
      lecture("ode", [scene("s1", null, "ODEs are the subject of this course."), scene("s2", null, QA_FILLER[0])]),
    ]);

    expect(teachingFindings(output).map((finding) => [finding.fieldPath, finding.rationale.includes("only talks about the course")])).toEqual([
      ["scenes.s1.narration", true],
      ["scenes.s2.narration", true],
    ]);
  });

  it("checks question text, and the narration of activities without scenes", async () => {
    const question: QaActivity = {
      id: "quiz",
      title: "Check",
      type: "question",
      narration: null,
      onScreenText: null,
      question: {
        prompt: QA_FILLER[3],
        options: [
          { id: "A", text: "Ordinary differential equations" },
          { id: "B", text: "Linear algebra" },
        ],
        answerKey: ["A"],
        rationale: QA_FILLER[4],
      },
      tutorGuidance: null,
      media: [],
    };
    const plain: QaActivity = { ...lecture("plain", []), scenes: [], readOnlyFields: [], narration: QA_FILLER[6] };
    const output = await evaluate([question, plain]);

    expect(teachingFindings(output).map((finding) => [finding.activityId, finding.fieldPath])).toEqual([
      ["quiz", "question.prompt"],
      ["quiz", "question.rationale"],
      ["plain", "narration"],
    ]);
    expect(teachingFindings(output)[0].rationale).toContain("The question only talks about the course or its subject");
    expect(teachingFindings(output)[1].rationale).toContain("The answer explanation tells learners about the reference or the source");
  });

  it("leaves text the source derives itself alone, and says when there is nothing to check", async () => {
    const vocabulary: QaActivity = {
      ...lecture("vocabulary", []),
      title: "Vocabulary",
      type: "other",
      scenes: undefined,
      narration: "ODE: the subject of this course.",
      readOnlyFields: ["narration"],
    };
    const output = await evaluate([vocabulary]);

    expect(teachingFindings(output)).toEqual([]);
    expect(teachingCheck(output, "vocabulary")?.status).toBe("not_applicable");
  });

  it("reads the subject from the lesson's topics, not the activity's title", async () => {
    const filler = QA_FILLER[7];
    const lesson: QaLessonContent = { ...ODE_LESSON, title: "Sophomore mathematics", learningObjectives: ["Model change over time."] };

    // Without the subject's own words, the spelled-out subject looks like teaching.
    expect(teachingFindings(await evaluate([lecture("a", [scene("s1", null, filler)], "Week one")], lesson))).toEqual([]);

    const byTopic = await evaluate([lecture("a", [scene("s1", null, filler)], "Week one")], {
      ...lesson,
      sections: [{ id: "1", topic: "Ordinary Differential Equations", objectives: [] }],
    });
    const byTitle = await evaluate([lecture("a", [scene("s1", null, filler)], "Ordinary differential equations")], lesson);

    expect(teachingFindings(byTopic).map((finding) => finding.fieldPath)).toEqual(["scenes.s1.narration"]);
    // A Kyron conversation is named after its question, so activity titles are not subject words.
    expect(teachingFindings(byTitle)).toEqual([]);
  });

  it("skips the format's opening and closing pages, as QA does everywhere", async () => {
    const welcome = "Welcome to this course.";
    const kyronScene = (id: string, title: string, narration: string): KyronScene => ({
      id,
      part: "lecture_video",
      title,
      text: "",
      narration,
      rawText: "",
      rawNarration: narration,
      hasVideo: false,
      captionsUrl: null,
      layout: "image_full",
      avatarStyle: null,
      hasImage: true,
      generationFailed: false,
    });
    const kyron: KyronActivity = {
      id: 501,
      name: "Introduction",
      type: "introduction",
      content: "",
      rawContent: "",
      question: null,
      answer: null,
      responses: [],
      knowledge: [],
      scenes: [
        kyronScene("1", FORMAT_OPENING_TITLE, welcome),
        kyronScene("2", "Rates", ORIGINAL_NARRATION[8]),
        kyronScene("3", FORMAT_CLOSING_TITLE, "Thank you for watching."),
      ],
      sectionId: null,
      questionBankSize: 0,
    };

    // The opening page's line would be filler anywhere else.
    expect(teachingProblem(welcome, lessonTerms([ODE_LESSON_TITLE]))).toBe("course_talk");

    const output = await evaluate([mapKyronActivity(kyron)]);

    expect(teachingFindings(output)).toEqual([]);
    expect(teachingCheck(output, "501")?.status).toBe("pass");
  });
});

describe("the teaching-content rule in the rubric", () => {
  it("is a required v4 structural criterion, so runs under v3 are not held to it", async () => {
    expect(RUBRIC_VERSION).toBe("v5");
    expect(criterionById("structure.teaching-content")).toMatchObject({
      target: "lesson",
      addedIn: "v4",
      title: "Scenes teach the topic",
      dimension: "structure",
      evaluator: "structural",
      required: true,
    });

    const pack = await getRubricPack("cpe");
    const checks = pack.criteria
      .filter((criterion) => criterion.target === "lesson" && criterion.required && !["human", "media"].includes(criterion.evaluator))
      .filter((criterion) => criterion.id !== "structure.teaching-content")
      .map((criterion) => ({ criterionId: criterion.id, status: "pass" }));
    const base = { target: "lesson", checks, findings: [], humanChecks: [], media: null } as unknown as StoredQaRun;

    expect(computeOutcome({ ...base, rubricVersion: "v3" } as StoredQaRun, pack).stage).not.toBe("incomplete");
    expect(computeOutcome({ ...base, rubricVersion: "v4" } as StoredQaRun, pack)).toMatchObject({
      stage: "incomplete",
      message: expect.stringContaining("Scenes teach the topic"),
    });
  });
});

describe("the scene picture rule in the rubric", () => {
  it("is a required v5 criterion that only a generated Kyron course is held to", async () => {
    expect(criterionById("structure.scene-pictures")).toMatchObject({
      target: "lesson",
      addedIn: "v5",
      title: "Scene pictures have no stray text",
      evaluator: "pictures",
      required: true,
    });

    const pack = await getRubricPack("cpe");
    const checks = pack.criteria
      .filter((criterion) => criterion.target === "lesson" && criterion.required && !["human", "media", "pictures"].includes(criterion.evaluator))
      .map((criterion) => ({ criterionId: criterion.id, status: "pass" }));
    const base = { target: "lesson", checks, findings: [], humanChecks: [], media: null, rubricVersion: "v5" };

    const kyron = { ...base, source: "kyron_mcp", pictureChecks: [] };

    // A pasted lesson has no Kyron pictures to read.
    expect(computeOutcome({ ...base, source: "manual" } as unknown as StoredQaRun, pack).stage).not.toBe("incomplete");
    // A Kyron course whose picture check ran is held to it.
    expect(computeOutcome(kyron as unknown as StoredQaRun, pack)).toMatchObject({
      stage: "incomplete",
      message: expect.stringContaining("Scene pictures have no stray text"),
    });
    // Not a run from before the rule, nor one whose source could not read pictures.
    expect(computeOutcome({ ...kyron, rubricVersion: "v4" } as unknown as StoredQaRun, pack).stage).not.toBe("incomplete");
    expect(computeOutcome({ ...base, source: "kyron_mcp" } as unknown as StoredQaRun, pack).stage).not.toBe("incomplete");
  });
});
