import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/server/qa/repository", () => ({
  getRubricApproval: async () => null,
  saveRubricApproval: async () => undefined,
}));

import { EXAMPLE_LESSON_PACKET } from "./fixtures/example-lesson-packet";
import { evaluateStructure } from "@/server/qa/evaluators/structural";
import { mergeEvaluation } from "@/server/qa/run-records";
import { buildSnapshot, parseLessonPacket } from "@/server/qa/snapshot";
import type { StoredQaRun } from "@/server/qa/types";
import type { QaRubricPack, QaScene } from "@/types/api";

const rubric = { criteria: [] } as unknown as QaRubricPack;

// Kyron's current slide layouts and video parts, with the older layouts QA
// has seen in stored courses.
const PICTURE_LAYOUTS = ["image_left", "image_full", "image_info", "full_bleed_image"];
const TEXT_LAYOUTS = ["text_left", "text_center", "text_bottom", "text_info"];
const OTHER_LAYOUTS = ["intro", "big_point__question"];
const PARTS = [
  "lecture_video",
  "question_video",
  "wait_video",
  "activity_question_video",
  "activity_wait_video",
  "analysis_wait_video",
];

function scene(id: string, setup: Partial<QaScene>): QaScene {
  return {
    id,
    part: "lecture_video",
    title: null,
    onScreenText: null,
    narration: "A narrated scene about partial differential equations.",
    hasVideo: false,
    ...setup,
  };
}

async function check(scenes: QaScene[]) {
  const parsed = parseLessonPacket({ ...EXAMPLE_LESSON_PACKET, activities: EXAMPLE_LESSON_PACKET.activities.slice(0, 1) });

  if (!parsed.ok) {
    throw new Error("packet should parse");
  }

  const packet = {
    ...parsed.packet,
    activities: [{ ...parsed.packet.activities[0], narration: scenes.map((item) => item.narration ?? "").join("\n\n"), scenes }],
  };
  const snapshot = buildSnapshot({ createdBy: "t", lessonId: "l", packet, source: "kyron_mcp" });

  return evaluateStructure({ snapshot, rubric, activityIds: null });
}

async function setupFindings(scenes: QaScene[]) {
  const result = await check(scenes);

  return result.findings
    .filter((finding) => finding.criterionId === "structure.scene-setup")
    .map((finding) => [finding.fieldPath, finding.severity, Boolean(finding.escalationReason)]);
}

describe("QA's scene setup check", () => {
  it("flags a picture layout without a picture, a scene Kyron failed, and an empty scene", async () => {
    const result = await check([
      scene("ok-picture", { layout: "image_info", hasImage: true, generationFailed: false }),
      scene("no-picture", { layout: "full_bleed_image", hasImage: false, generationFailed: false }),
      scene("failed", { layout: "intro", hasImage: false, generationFailed: true }),
      scene("empty", { layout: "intro", hasImage: false, generationFailed: false, narration: null }),
    ]);
    const setup = result.findings.filter((finding) => finding.criterionId === "structure.scene-setup");

    expect(setup.map((finding) => [finding.fieldPath, finding.severity, Boolean(finding.escalationReason)])).toEqual([
      ["scenes.no-picture.setup", "major", true],
      ["scenes.failed.setup", "major", true],
      ["scenes.empty.setup", "minor", false],
    ]);
    expect(result.checks.find((item) => item.criterionId === "structure.scene-setup")?.status).toBe("fail");
  });

  it("knows every stored layout and part: picture slides need a picture, text slides need text, waiting videos are silent", async () => {
    for (const part of PARTS) {
      const waiting = part.endsWith("wait_video");
      const narration = waiting ? null : "A narrated scene about partial differential equations.";

      for (const layout of PICTURE_LAYOUTS) {
        const bare = await setupFindings([scene("s", { part, layout, hasImage: false, generationFailed: false, narration })]);
        const set = await setupFindings([scene("s", { part, layout, hasImage: true, generationFailed: false, narration })]);

        expect(bare, `${part} ${layout} without a picture`).toEqual([["scenes.s.setup", "major", true]]);
        expect(set, `${part} ${layout} with a picture`).toEqual([]);
      }

      for (const layout of TEXT_LAYOUTS) {
        const blank = await setupFindings([scene("s", { part, layout, hasImage: false, generationFailed: false, narration })]);
        const written = await setupFindings([
          scene("s", { part, layout, hasImage: false, generationFailed: false, narration, onScreenText: "Order: the highest derivative" }),
        ]);

        expect(blank, `${part} ${layout} with no text`).toEqual(waiting ? [] : [["scenes.s.onScreenText", "major", false]]);
        expect(written, `${part} ${layout} with text`).toEqual([]);
      }

      for (const layout of OTHER_LAYOUTS) {
        const plain = await setupFindings([scene("s", { part, layout, hasImage: false, generationFailed: false, narration })]);

        expect(plain, `${part} ${layout}`).toEqual([]);
      }
    }
  });

  it("lets QA write the text of a blank text slide, but leaves a missing picture to the person", async () => {
    const output = await check([
      scene("blank", { title: "Order", layout: "text_center", hasImage: false, generationFailed: false }),
      scene("no-picture", { layout: "image_left", hasImage: false, generationFailed: false }),
    ]);
    const blank = output.findings.find((finding) => finding.fieldPath === "scenes.blank.onScreenText");

    expect(blank).toMatchObject({
      criterionId: "structure.scene-setup",
      severity: "major",
      expectedBehavior: "On-screen text for a text slide.",
      rationale:
        "Scene 1 (Order): This scene is a text slide with no text on it, so the slide would be blank and Kyron may fail to generate the scene.",
    });
    expect(blank).not.toHaveProperty("escalationReason");

    const run = mergeEvaluation({ checks: [], findings: [] } as unknown as StoredQaRun, {
      evaluator: "structural",
      output,
      scope: null,
      snapshotId: "snap-1",
    });

    expect(run.findings.find((item) => item.fieldPath === "scenes.blank.onScreenText")).toMatchObject({
      status: "open",
      proposalAttempted: false,
      escalationReason: null,
    });
    expect(run.findings.find((item) => item.fieldPath === "scenes.no-picture.setup")).toMatchObject({
      status: "escalated",
      escalationReason: expect.stringContaining("Regenerate the scene's picture in Kyron"),
    });
  });

  it("leaves a scene Kyron gave no slide layout to the person", async () => {
    const result = await check([scene("bare", { title: "Order", layout: null, hasImage: false, generationFailed: false })]);
    const finding = result.findings.find((item) => item.criterionId === "structure.scene-setup");

    expect(finding).toMatchObject({ fieldPath: "scenes.bare.setup", severity: "major" });
    expect(finding?.rationale).toContain("Scene 1 (Order): Kyron did not give this scene a slide layout");
    expect(finding?.escalationReason).toContain("Regenerate the scene in Kyron");
    expect(finding?.escalationReason).toContain("left for your check of the content and scenes");

    // A scene Kyron failed to generate is named as that, not as a missing layout.
    const failed = await check([scene("failed", { layout: null, hasImage: false, generationFailed: true })]);

    expect(failed.findings.find((item) => item.criterionId === "structure.scene-setup")?.rationale).toContain(
      "Kyron did not finish generating this scene",
    );
  });

  it("needs a question slide's text only on a text layout", async () => {
    expect(
      await setupFindings([
        scene("q1", { part: "question_video", layout: "big_point__question", hasImage: false, generationFailed: false }),
        scene("q2", { part: "activity_question_video", layout: "text_center", hasImage: false, generationFailed: false }),
        scene("q3", {
          part: "question_video",
          layout: "text_bottom",
          hasImage: false,
          generationFailed: false,
          onScreenText: "Which equation is first order?",
        }),
      ]),
    ).toEqual([["scenes.q2.onScreenText", "major", false]]);
  });

  it("passes a well set-up lesson, and skips scenes read before the setup was recorded", async () => {
    const good = await check([scene("a", { layout: "image_info", hasImage: true, generationFailed: false })]);

    expect(good.findings.filter((finding) => finding.criterionId === "structure.scene-setup")).toEqual([]);
    expect(good.checks.find((item) => item.criterionId === "structure.scene-setup")?.status).toBe("pass");

    const old = await check([scene("b", { narration: "Narrated." })]);

    expect(old.findings.filter((finding) => finding.criterionId === "structure.scene-setup")).toEqual([]);
    expect(old.checks.find((item) => item.criterionId === "structure.scene-setup")?.status).toBe("not_applicable");
  });

  it("sends a blocking setup problem straight to the person, not the fix agent", async () => {
    const output = await check([scene("no-picture", { layout: "image_info", hasImage: false, generationFailed: false })]);
    const run = mergeEvaluation({ checks: [], findings: [] } as unknown as StoredQaRun, {
      evaluator: "structural",
      output,
      scope: null,
      snapshotId: "snap-1",
    });
    const finding = run.findings.find((item) => item.criterionId === "structure.scene-setup");

    expect(finding).toMatchObject({
      status: "escalated",
      proposalAttempted: true,
      escalationReason: expect.stringContaining("Scene 1: This scene's layout shows a picture"),
    });
    // Left for the person's check of the content and scenes, not sent to Kyron Studio.
    expect(finding?.escalationReason).toContain("left for your check of the content and scenes");
    expect(finding?.escalationReason).not.toContain("Kyron Studio");

    // The person fixes the scene in Kyron; the re-check no longer reports it.
    const fixed = await check([scene("no-picture", { layout: "image_info", hasImage: true, generationFailed: false })]);
    const after = mergeEvaluation(run, { evaluator: "structural", output: fixed, scope: null, snapshotId: "snap-2" });

    expect(after.findings.find((item) => item.criterionId === "structure.scene-setup")?.status).toBe("fixed");
  });

  it("does not flag silent waiting videos", async () => {
    const result = await check([
      scene("wait", { part: "wait_video", layout: "big_point__question", hasImage: false, generationFailed: false, narration: null }),
      scene("wait-text", { part: "activity_wait_video", layout: "text_center", hasImage: false, generationFailed: false, narration: null }),
      scene("feedback", { part: "analysis_wait_video", layout: "intro", hasImage: false, generationFailed: false, narration: null }),
    ]);

    expect(result.findings.filter((finding) => finding.criterionId === "structure.scene-setup")).toEqual([]);
  });

  it("holds only runs made under rubric v3 or later to the scene setup rule", async () => {
    const { computeOutcome } = await import("@/server/qa/run-records");
    const { getRubricPack } = await import("@/server/qa/rubrics");
    const rubric = await getRubricPack("cpe");
    const lessonCriteria = rubric.criteria.filter(
      (criterion) => criterion.target === "lesson" && criterion.required && !["human", "media"].includes(criterion.evaluator),
    );
    // Every required check passed except those named.
    const runWithout = (rubricVersion: string, ...missing: string[]) =>
      ({
        target: "lesson",
        checks: lessonCriteria
          .filter((criterion) => !missing.includes(criterion.id))
          .map((criterion) => ({ criterionId: criterion.id, status: "pass" })),
        findings: [],
        humanChecks: [],
        media: null,
        rubricVersion,
      }) as unknown as StoredQaRun;

    expect(rubric.version).toBe("v5");
    expect(computeOutcome(runWithout("v2", "structure.scene-setup", "structure.teaching-content"), rubric).stage).not.toBe(
      "incomplete",
    );
    expect(computeOutcome(runWithout("v3", "structure.scene-setup", "structure.teaching-content"), rubric).stage).toBe(
      "incomplete",
    );
    // A v3 run is held to the scene setup rule but not to v4's teaching-content rule.
    expect(computeOutcome(runWithout("v3", "structure.teaching-content"), rubric).stage).not.toBe("incomplete");
    expect(computeOutcome(runWithout("v4", "structure.scene-setup"), rubric).stage).toBe("incomplete");
  });
});
