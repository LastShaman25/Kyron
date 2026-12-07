import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  advancePictureChecks,
  describePictureChecks,
  endPictureChecks,
  onlyRedrawsLeft,
  type Picture,
  type PictureAccess,
  pictureEvaluation,
  picturesSettled,
  picturesToCheck,
  REDRAW_TIMEOUT_MS,
} from "@/server/qa/scene-pictures";
import type { PictureCheck } from "@/server/qa/types";
import type { KyronCourseReview, KyronReviewScene } from "@/types/api";

const picture = (text: string): Picture => ({ bytes: new TextEncoder().encode(text), contentType: "image/png" });
const usage = { purpose: "qa.pictures", inputTokens: 500, outputTokens: 60, reasoningTokens: 0 };
const T0 = Date.parse("2026-12-07T18:00:00.000Z");
const MINUTE = 60_000;

class SignInLost extends Error {}

// Kyron's pictures by scene: a picture "shows stray text" when its bytes say
// "palette"; a redraw replaces it with the next one queued for the scene (or
// leaves the old one while Kyron is still drawing).
function fakeKyron(pictures: Record<string, string | null>, redrawn: Record<string, string[]> = {}, redrawRefusal: string | null = null) {
  const current = { ...pictures };
  const redraws: string[] = [];
  const access: PictureAccess = {
    read: async (check) => {
      const value = current[check.sceneId];

      return value === undefined || value === null ? null : picture(value);
    },
    redrawRefusal,
    redraw: vi.fn(async (check: PictureCheck) => {
      redraws.push(check.sceneId);
      current[check.sceneId] = redrawn[check.sceneId]?.shift() ?? current[check.sceneId];

      return true;
    }),
    inspect: vi.fn(async (seen: Picture) => {
      const stray = new TextDecoder().decode(seen.bytes).includes("palette");

      return { stray, description: stray ? "A color palette with hex codes along the right edge." : "", usage };
    }),
    stopsRun: (error) => error instanceof SignInLost,
  };

  return { access, redraws, current };
}

function check(sceneId: string, overrides: Partial<PictureCheck> = {}): PictureCheck {
  return {
    activityId: "510408",
    sceneId,
    part: "lecture_video",
    title: `Scene ${sceneId}`,
    status: "pending",
    redraws: 0,
    failures: 0,
    problem: null,
    redrawnFrom: null,
    redrawRequestedAt: null,
    ...overrides,
  };
}

describe("choosing the pictures to check", () => {
  it("takes every scene with a picture, except the template's pages and pictures Kyron failed to make", () => {
    const scene = (id: string, overrides: Partial<KyronReviewScene> = {}): KyronReviewScene => ({
      id,
      part: "lecture_video",
      partLabel: "Lecture video",
      title: `Scene ${id}`,
      onScreenText: null,
      narration: "Narration.",
      layout: "image_left",
      avatarStyle: "circular",
      imageFit: "contain",
      formatPage: null,
      media: { hasPicture: true, generationFailed: false },
      ...overrides,
    });
    const review = {
      activities: [
        {
          id: "510406",
          scenes: [
            scene("1", { title: "Course opening page", formatPage: "opening" }),
            scene("2"),
            scene("3", { media: { hasPicture: false, generationFailed: false } }),
            scene("4", { media: { hasPicture: true, generationFailed: true } }),
          ],
        },
        { id: "510407", scenes: [scene("5", { part: "question_video" })] },
      ],
    } as unknown as KyronCourseReview;

    expect(picturesToCheck(review).map((item) => [item.activityId, item.sceneId, item.part, item.status])).toEqual([
      ["510406", "2", "lecture_video", "pending"],
      ["510407", "5", "question_video", "pending"],
    ]);
    expect(picturesToCheck(null)).toEqual([]);
  });
});

describe("checking scene pictures", () => {
  it("passes a clean picture, saves the redraw of one with stray text first, and asks Kyron for it in the next step", async () => {
    const kyron = fakeKyron({ a: "diagram", b: "diagram + palette" }, { b: ["diagram, redrawn"] });
    const first = await advancePictureChecks([check("a"), check("b")], kyron.access, T0);

    // Saved before anything is sent, so an interrupted step never asks twice.
    expect(first.checks.map((item) => [item.sceneId, item.status, item.redraws])).toEqual([
      ["a", "clean", 0],
      ["b", "redraw_due", 0],
    ]);
    expect(first.checks[1]).toMatchObject({ problem: "A color palette with hex codes along the right edge.", redrawnFrom: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(kyron.redraws).toEqual([]);
    expect(first.usage).toHaveLength(2);
    expect(onlyRedrawsLeft(first.checks)).toBe(false);

    // The next step asks for it, finds the new picture and checks it.
    const second = await advancePictureChecks(first.checks, kyron.access, T0 + MINUTE);

    expect(kyron.redraws).toEqual(["b"]);
    expect(second.notes).toEqual([
      'Asked Kyron to redraw the picture of "Scene b": A color palette with hex codes along the right edge.',
    ]);
    expect(second.checks[1]).toMatchObject({ status: "clean", redraws: 1, problem: null, redrawRequestedAt: new Date(T0 + MINUTE).toISOString() });
    expect(picturesSettled(second.checks)).toBe(true);
    expect(describePictureChecks(second.checks)).toBe("Scene pictures: 2 checked, 2 clean (1 after a redraw), 0 left to a person, 0 not checked.");
  });

  it("sends the redraws of one step one after another", async () => {
    const kyron = fakeKyron({ a: "palette", b: "palette", c: "palette" });
    let running = 0;
    let most = 0;

    kyron.access.redraw = vi.fn(async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;

      return true;
    });

    const due = (await advancePictureChecks([check("a"), check("b"), check("c")], kyron.access, T0)).checks;

    await advancePictureChecks(due, kyron.access, T0 + MINUTE);
    expect(kyron.access.redraw).toHaveBeenCalledTimes(3);
    expect(most).toBe(1);
  });

  it("waits while Kyron serves the old picture or none, up to 10 minutes", async () => {
    const kyron = fakeKyron({ b: "palette" });
    let checks = (await advancePictureChecks([check("b")], kyron.access, T0)).checks;

    checks = (await advancePictureChecks(checks, kyron.access, T0)).checks;
    expect(checks[0]).toMatchObject({ status: "redrawing", redraws: 1 });
    expect(onlyRedrawsLeft(checks)).toBe(true);

    // No picture while Kyron draws the new one: still waiting.
    kyron.current.b = null;
    checks = (await advancePictureChecks(checks, kyron.access, T0 + 5 * MINUTE)).checks;
    expect(checks[0].status).toBe("redrawing");

    kyron.current.b = "palette";
    checks = (await advancePictureChecks(checks, kyron.access, T0 + REDRAW_TIMEOUT_MS)).checks;
    expect(checks[0]).toMatchObject({ status: "flagged" });
    expect(checks[0].problem).toMatch(/Kyron had not finished redrawing it after 10 minutes\.$/);
  });

  it("redraws a picture once, then leaves it to a person", async () => {
    const kyron = fakeKyron({ b: "palette" }, { b: ["palette again"] });
    let checks = (await advancePictureChecks([check("b")], kyron.access, T0)).checks;

    checks = (await advancePictureChecks(checks, kyron.access, T0)).checks;

    expect(kyron.redraws).toEqual(["b"]);
    expect(checks[0]).toMatchObject({ status: "flagged", redraws: 1 });
    expect(checks[0].problem).toBe("A color palette with hex codes along the right edge. It still shows after Kyron redrew the picture once.");
  });

  it("leaves a picture to a person, with what the check saw, when Kyron cannot redraw it", async () => {
    const kyron = fakeKyron({ b: "palette" });

    kyron.access.redraw = vi.fn(async () => {
      throw new Error("Kyron update_lesson_activity failed: lock version is stale");
    });

    let checks = (await advancePictureChecks([check("b")], kyron.access, T0)).checks;

    checks = (await advancePictureChecks(checks, kyron.access, T0)).checks;
    expect(checks[0]).toMatchObject({ status: "flagged", redraws: 0 });
    expect(checks[0].problem).toBe(
      "A color palette with hex codes along the right edge. Kyron could not redraw it (Kyron update_lesson_activity failed: lock version is stale).",
    );
    // Not checked by the model again.
    expect(kyron.access.inspect).toHaveBeenCalledTimes(1);
    expect(pictureEvaluation(checks).findings).toHaveLength(1);
  });

  it("flags a picture at once when QA may not redraw it, saying why", async () => {
    const kyron = fakeKyron({ b: "palette" }, {}, "The course's videos were already rendered, so QA did not have Kyron redraw it.");
    const { checks } = await advancePictureChecks([check("b")], kyron.access, T0);

    expect(kyron.redraws).toEqual([]);
    expect(checks[0]).toMatchObject({ status: "flagged", redraws: 0 });
    expect(checks[0].problem).toMatch(/already rendered, so QA did not have Kyron redraw it\.$/);
  });

  it("marks a picture not checked when there is none, or its checks keep failing", async () => {
    const kyron = fakeKyron({ a: null, b: "diagram" });

    kyron.access.inspect = vi.fn(async () => {
      throw new Error("The qa.pictures check stopped early (max_output_tokens).");
    });

    let checks = (await advancePictureChecks([check("a"), check("b")], kyron.access, T0)).checks;

    expect(checks.map((item) => [item.status, item.failures])).toEqual([
      ["unchecked", 0],
      ["pending", 1],
    ]);
    checks = (await advancePictureChecks(checks, kyron.access, T0)).checks;
    expect(checks[1]).toMatchObject({ status: "unchecked", failures: 2 });
    expect(checks[1].problem).toContain("max_output_tokens");
  });

  it("passes on an error that stops the run, such as a lost Kyron sign-in", async () => {
    const kyron = fakeKyron({ b: "diagram" });

    kyron.access.read = vi.fn(async () => {
      throw new SignInLost("Kyron is not connected. Use Connect Kyron first.");
    });

    await expect(advancePictureChecks([check("b")], kyron.access, T0)).rejects.toBeInstanceOf(SignInLost);
  });

  it("checks at most three pictures a step", async () => {
    const kyron = fakeKyron(Object.fromEntries(Array.from({ length: 7 }, (_, index) => [`s${index}`, "diagram"])));
    const first = await advancePictureChecks(Array.from({ length: 7 }, (_, index) => check(`s${index}`)), kyron.access, T0);

    expect(first.checks.filter((item) => item.status === "clean")).toHaveLength(3);
    expect(kyron.access.inspect).toHaveBeenCalledTimes(3);
  });
});

describe("a picture check that could not finish", () => {
  it("marks what is still open as not checked and keeps the rest", () => {
    const ended = endPictureChecks(
      [check("a", { status: "clean" }), check("b", { status: "redrawing", redraws: 1 }), check("c")],
      "The step did not finish within 5 minutes.",
    );

    expect(ended.checksNow.map((item) => item.status)).toEqual(["clean", "unchecked", "unchecked"]);
    expect(ended.checks).toEqual([expect.objectContaining({ status: "not_tested", summary: "2 of 3 picture(s) could not be checked." })]);
  });

  it("leaves the criterion not tested when no picture was even listed", () => {
    expect(endPictureChecks([], "Kyron timed out.")).toMatchObject({
      checksNow: [],
      checks: [{ criterionId: "structure.scene-pictures", activityId: null, status: "not_tested" }],
    });
  });
});

describe("the picture check's results", () => {
  it("passes a course without pictures, so the required check is not left open", () => {
    expect(pictureEvaluation([])).toEqual({
      checks: [
        {
          criterionId: "structure.scene-pictures",
          evaluator: "pictures",
          activityId: null,
          status: "pass",
          summary: "The course has no scene pictures to check.",
        },
      ],
      findings: [],
      usage: [],
    });
  });

  it("gives each activity a result, and each flagged picture a finding that goes straight to a person", () => {
    const output = pictureEvaluation([
      check("a", { status: "clean" }),
      check("b", { status: "flagged", redraws: 1, problem: "Hex codes along the right edge. It still shows after Kyron redrew the picture once." }),
      check("c", { activityId: "510410", status: "clean", redraws: 1 }),
      check("d", { activityId: "510412", status: "unchecked", problem: "Kyron has no picture for this scene now." }),
    ]);

    expect(output.checks.map((item) => [item.activityId, item.status, item.summary])).toEqual([
      ["510408", "fail", "1 of 2 picture(s) show stray text."],
      ["510410", "pass", "1 picture(s) checked; no stray text after Kyron redrew them."],
      ["510412", "not_tested", "1 of 1 picture(s) could not be checked."],
    ]);
    expect(output.findings).toEqual([
      expect.objectContaining({
        criterionId: "structure.scene-pictures",
        evaluator: "pictures",
        activityId: "510408",
        fieldPath: "scenes.b.picture",
        severity: "major",
        observedText: "Hex codes along the right edge. It still shows after Kyron redrew the picture once.",
        escalationReason: "QA had Kyron redraw this picture once; a person redraws or replaces it in Kyron Studio.",
      }),
    ]);
  });
});
