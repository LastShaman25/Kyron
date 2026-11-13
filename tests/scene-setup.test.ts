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

describe("QA's scene setup check", () => {
  it("flags a picture layout without a picture, a scene Kyron failed, and an empty scene", async () => {
    const result = await check([
      scene("ok-picture", { layout: "image_info", hasImage: true, generationFailed: false }),
      scene("no-picture", { layout: "full_bleed_image", hasImage: false, generationFailed: false }),
      scene("failed", { layout: "intro", hasImage: false, generationFailed: true }),
      scene("empty", { layout: "text_info", hasImage: false, generationFailed: false, narration: null }),
    ]);
    const setup = result.findings.filter((finding) => finding.criterionId === "structure.scene-setup");

    expect(setup.map((finding) => [finding.fieldPath, finding.severity, Boolean(finding.escalationReason)])).toEqual([
      ["scenes.no-picture.setup", "major", true],
      ["scenes.failed.setup", "major", true],
      ["scenes.empty.setup", "minor", false],
    ]);
    expect(result.checks.find((item) => item.criterionId === "structure.scene-setup")?.status).toBe("fail");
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
    const checks = lessonCriteria
      .filter((criterion) => criterion.id !== "structure.scene-setup")
      .map((criterion) => ({ criterionId: criterion.id, status: "pass" }));
    const base = { target: "lesson", checks, findings: [], humanChecks: [], media: null } as unknown as StoredQaRun;

    expect(computeOutcome({ ...base, rubricVersion: "v2" } as StoredQaRun, rubric).stage).not.toBe("incomplete");
    expect(computeOutcome({ ...base, rubricVersion: "v3" } as StoredQaRun, rubric).stage).toBe("incomplete");
  });
});
