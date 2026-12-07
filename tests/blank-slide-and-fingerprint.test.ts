import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/server/qa/repository", () => ({ getRubricApproval: vi.fn(async () => null), saveRubricApproval: vi.fn() }));

import { evaluateStructure } from "@/server/qa/evaluators/structural";
import { getRubricPack } from "@/server/qa/rubrics";
import {
  activityFieldPaths,
  buildSnapshot,
  hashPacket,
  parseLessonPacket,
  readActivityField,
  reviewFingerprint,
} from "@/server/qa/snapshot";
import type { KyronCourseReview, QaActivity, QaScene } from "@/types/api";

import { EXAMPLE_LESSON_PACKET } from "./fixtures/example-lesson-packet";

function packetWith(scenes: QaScene[]) {
  const parsed = parseLessonPacket({ ...EXAMPLE_LESSON_PACKET, activities: EXAMPLE_LESSON_PACKET.activities.slice(0, 1) });

  if (!parsed.ok) {
    throw new Error("packet should parse");
  }

  return {
    ...parsed.packet,
    activities: [{ ...parsed.packet.activities[0], narration: scenes.map((item) => item.narration ?? "").join("\n\n"), scenes }],
  };
}

const textSlide: QaScene = {
  id: "s1",
  part: "lecture_video",
  title: "Value to ODE",
  onScreenText: null,
  narration: "Reading a rule for how a quantity changes, not just its value at one time.",
  hasVideo: false,
  layout: "text_center",
  hasImage: false,
  generationFailed: false,
};
const pictureSlide: QaScene = { ...textSlide, id: "s2", layout: "image_left", hasImage: true };

describe("a blank text slide", () => {
  it("can be given its text: its on-screen text reads as empty and is editable", () => {
    const activity = packetWith([textSlide, pictureSlide]).activities[0] as QaActivity;

    expect(readActivityField(activity, "scenes.s1.onScreenText")).toBe("");
    expect(activityFieldPaths(activity)).toContain("scenes.s1.onScreenText");
    // A picture slide's missing text is not a field to fill.
    expect(readActivityField(activity, "scenes.s2.onScreenText")).toBeNull();
    expect(activityFieldPaths(activity)).not.toContain("scenes.s2.onScreenText");
  });

  it("is a major finding QA can fix, at the slide's on-screen text", async () => {
    const snapshot = buildSnapshot({ createdBy: "t", lessonId: "l", packet: packetWith([textSlide]), source: "kyron_mcp" });
    const result = await evaluateStructure({ snapshot, rubric: await getRubricPack("cpe"), activityIds: null });
    const slide = result.findings.find((finding) => finding.criterionId === "structure.scene-setup");

    expect(slide).toMatchObject({ fieldPath: "scenes.s1.onScreenText", severity: "major" });
    expect(slide?.escalationReason ?? null).toBeNull();
  });

  it("still gets its fixable finding when Kyron also failed to generate the scene", async () => {
    const failed: QaScene = { ...textSlide, generationFailed: true };
    const snapshot = buildSnapshot({ createdBy: "t", lessonId: "l", packet: packetWith([failed]), source: "kyron_mcp" });
    const result = await evaluateStructure({ snapshot, rubric: await getRubricPack("cpe"), activityIds: null });
    const setup = result.findings.filter((finding) => finding.criterionId === "structure.scene-setup");

    expect(setup.map((finding) => [finding.fieldPath, Boolean(finding.escalationReason)])).toEqual([
      ["scenes.s1.setup", true],
      ["scenes.s1.onScreenText", false],
    ]);
  });

  it("does not flag a silent waiting video with no layout", async () => {
    const waiting: QaScene = { ...textSlide, id: "w1", part: "wait_video", layout: null, narration: null };
    const snapshot = buildSnapshot({ createdBy: "t", lessonId: "l", packet: packetWith([pictureSlide, waiting]), source: "kyron_mcp" });
    const result = await evaluateStructure({ snapshot, rubric: await getRubricPack("cpe"), activityIds: null });

    expect(result.findings.filter((finding) => finding.criterionId === "structure.scene-setup")).toEqual([]);
  });
});

describe("the content fingerprint", () => {
  it("ignores whether a reference is a request or material", () => {
    const packet = packetWith([pictureSlide]);
    const references = [{ title: "Workspace source text", text: "Build a course of ODE for sophomore." }];

    expect(hashPacket({ ...packet, references: references.map((reference) => ({ ...reference, kind: "request" as const })) })).toBe(
      hashPacket({ ...packet, references }),
    );
    expect(hashPacket({ ...packet, references: [{ ...references[0], text: "Something else." }] })).not.toBe(
      hashPacket({ ...packet, references }),
    );
  });
});

describe("the review fingerprint of an approved course", () => {
  it("ignores Kyron's template settings shown since Dec 7, 2026, so earlier approvals still match", () => {
    const review = {
      lessonFields: [{ label: "Name", value: "Simple Harmonic Motion" }],
      presentation: [
        { label: "Slide template", value: "Custom background" },
        { label: "Logo on scenes", value: "No" },
      ],
      sections: [],
      misconceptions: [],
      vocabulary: [],
      activities: [],
    } as unknown as KyronCourseReview;
    const shownNow = {
      ...review,
      presentation: [
        ...review.presentation,
        { label: "Background picture", value: "Set" },
        { label: "Doodle background texture", value: "No" },
        { label: "Logo", value: "The lesson's own" },
      ],
    };

    expect(reviewFingerprint(shownNow)).toBe(reviewFingerprint(review));
    // Other presentation settings still count.
    expect(
      reviewFingerprint({ ...review, presentation: [{ label: "Slide template", value: "Doodle" }, review.presentation[1]] }),
    ).not.toBe(reviewFingerprint(review));
  });
});
