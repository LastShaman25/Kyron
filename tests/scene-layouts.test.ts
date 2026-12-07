import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/server/qa/repository", () => ({
  getRubricApproval: async () => null,
  saveRubricApproval: async () => undefined,
}));

import { EXAMPLE_LESSON_PACKET } from "./fixtures/example-lesson-packet";
import { evaluateStructure } from "@/server/qa/evaluators/structural";
import {
  closingTarget,
  FORMAT_CLOSING_TITLE,
  FORMAT_OPENING_TITLE,
  openingTarget,
  pageRepairs,
  parseThemeLayouts,
  renderBlockers,
  templatePageProblems,
  themeLayoutProblems,
} from "@/server/qa/scene-layouts";
import { buildSnapshot, parseLessonPacket, reviewFingerprint } from "@/server/qa/snapshot";
import type { KyronCourseReview, KyronReviewActivity, KyronReviewScene, QaRubricPack } from "@/types/api";

// The custom-background theme's layouts, as Kyron listed them on Dec 7, 2026.
const THEME_LAYOUTS = [
  { name: "text_left", label: "Text Left" },
  { name: "text_center", label: "Centered Text" },
  { name: "text_bottom", label: "Text Bottom" },
  { name: "image_left", label: "Image Left" },
  { name: "image_full", label: "Full Image" },
];

function reviewScene(id: string, setup: Partial<KyronReviewScene> = {}): KyronReviewScene {
  return {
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
    ...setup,
  };
}

function templatePage(id: string, page: "opening" | "closing", setup: Partial<KyronReviewScene> = {}): KyronReviewScene {
  return reviewScene(id, {
    title: page === "opening" ? FORMAT_OPENING_TITLE : FORMAT_CLOSING_TITLE,
    narration: page === "opening" ? "Welcome." : "Thank you for watching.",
    layout: "image_full",
    avatarStyle: "invisible",
    imageFit: "cover",
    formatPage: page,
    ...setup,
  });
}

function reviewActivity(id: string, name: string, kyronType: string, scenes: KyronReviewScene[]): KyronReviewActivity {
  return {
    id,
    name,
    kyronType,
    typeLabel: kyronType,
    sectionId: null,
    script: null,
    question: null,
    explanation: null,
    modelAnswer: null,
    options: [],
    modelAnswers: [],
    questionBank: [],
    knowledge: [],
    scenes,
  };
}

// Shaped like draft 14949 (Trigonometry, Dec 7, 2026): lectures and
// conversations only, no opening page, and the closing page written as
// full_bleed_image, which the theme cannot draw.
function trigonometry(overrides: Partial<KyronCourseReview> = {}): KyronCourseReview {
  return {
    lessonFields: [{ label: "Name", value: "Trigonometry Fundamentals" }],
    presentation: [{ label: "Slide template", value: "Custom background" }],
    sections: [],
    misconceptions: [],
    vocabulary: [],
    themeLayouts: THEME_LAYOUTS,
    activities: [
      reviewActivity("510338", "Modeling Measurements", "lecture", [
        reviewScene("620180", { layout: "image_full", imageFit: "cover" }),
        reviewScene("620182", { layout: "text_left", media: { hasPicture: false, generationFailed: false } }),
      ]),
      reviewActivity("510339", "How do labels on a triangle sketch affect the answer?", "clarifying_conversation", [
        reviewScene("620184", { part: "question_video", layout: "text_bottom", title: null }),
      ]),
      reviewActivity("510346", "Model Symbols Matter", "lecture", [
        reviewScene("620199", { layout: "image_full", imageFit: "cover" }),
        templatePage("620205", "closing", { layout: "full_bleed_image" }),
      ]),
    ],
    ...overrides,
  };
}

describe("the layouts a course's theme can draw", () => {
  it("keeps only the names and labels Kyron lists, never the previews", () => {
    const answer = THEME_LAYOUTS.map((layout) => ({
      layout_name: layout.name,
      label: layout.label,
      html: "<body style=\"background-image: url('https://signed.example/x?token=secret')\"></body>",
    }));

    expect(parseThemeLayouts(answer)).toEqual(THEME_LAYOUTS);
    expect(JSON.stringify(parseThemeLayouts(answer))).not.toMatch(/https|token|body/);
    expect(parseThemeLayouts([{ layout_name: "<script>", label: "x" }, { layout_name: "image_full" }])).toEqual([
      { name: "image_full", label: "Full Image" },
    ]);
    expect(parseThemeLayouts({ error: "no such scene" })).toBeNull();
    expect(parseThemeLayouts([])).toBeNull();
  });

  it("places the opening page in the Introduction or the first lecture, the closing page in the Conclusion or the last lecture", () => {
    const course = [
      { id: 1, type: "clarifying_conversation" },
      { id: 2, type: "lecture" },
      { id: 3, type: "lecture" },
      { id: 4, type: "reflection_conversation" },
    ];

    expect(openingTarget(course)?.id).toBe(2);
    expect(closingTarget(course)?.id).toBe(3);
    expect(openingTarget([...course, { id: 5, type: "introduction" }])?.id).toBe(5);
    expect(closingTarget([{ id: 0, type: "conclusion" }, ...course])?.id).toBe(0);
    expect(openingTarget([{ id: 1, type: "clarifying_conversation" }])).toBeNull();
    expect(closingTarget([])).toBeNull();
  });

  it("repairs a page only for what it lacks", () => {
    const standard = { layout: "image_full", avatarStyle: "invisible", imageFit: "cover", hasPicture: true };

    expect(pageRepairs(standard)).toEqual({ setup: false, picture: false });
    expect(pageRepairs({ ...standard, layout: "full_bleed_image" })).toEqual({ setup: true, picture: false });
    expect(pageRepairs({ ...standard, avatarStyle: "circular" })).toEqual({ setup: true, picture: false });
    expect(pageRepairs({ ...standard, hasPicture: false })).toEqual({ setup: false, picture: true });
    // Kyron not saying is no reason to write.
    expect(pageRepairs({ ...standard, avatarStyle: null, imageFit: null })).toEqual({ setup: false, picture: false });
  });

  it("finds scenes in a layout the theme cannot draw, and the template's missing pages", () => {
    expect(themeLayoutProblems(trigonometry())).toEqual([
      {
        activityId: "510346",
        activityName: "Model Symbols Matter",
        sceneId: "620205",
        sceneLabel: `Scene 2 (${FORMAT_CLOSING_TITLE})`,
        layout: "full_bleed_image",
        formatPage: "closing",
      },
    ]);
    const pages = [
      { page: "opening", kind: "missing", layout: null, activityId: "510338", activityName: "Modeling Measurements", sceneId: null },
      { page: "closing", kind: "layout", layout: "full_bleed_image", activityId: "510346", activityName: "Model Symbols Matter", sceneId: "620205" },
    ];

    expect(templatePageProblems(trigonometry())).toEqual(pages);
    // The template's pages need no list of the theme's layouts; Kyron's own
    // scenes are judged only with it.
    expect(templatePageProblems(trigonometry({ themeLayouts: undefined }))).toEqual(pages);
    expect(themeLayoutProblems(trigonometry({ themeLayouts: undefined }))).toEqual([]);
    // Without the template's theme its pages are not expected.
    expect(templatePageProblems(trigonometry({ presentation: [{ label: "Slide template", value: "Doodle" }] }))).toEqual([]);
  });

  it("holds a render for a scene the theme cannot draw, or a template page QA could not repair, but not for a missing page", () => {
    const blockers = renderBlockers(trigonometry());

    expect(blockers).toEqual([
      `The template's closing page in "Model Symbols Matter" is in the "Full picture" layout instead of Full Image, and QA could not repair it. Run QA again.`,
    ]);
    // When QA may not write, it says so instead of asking for another run.
    expect(renderBlockers(trigonometry(), { qaMayRepair: false })[0]).toContain(
      "QA may not change this Kyron draft, so it could not repair it. Switch the page to Full Image with its picture in Kyron Studio",
    );
    // Under another theme QA leaves its pages alone: they are judged like
    // any scene, by the theme's layouts.
    const restyled = trigonometry({ presentation: [{ label: "Slide template", value: "Doodle" }] });

    expect(renderBlockers(restyled)).toEqual([
      `The template's closing page in "Model Symbols Matter" uses the layout "Full picture", which this course's theme cannot draw, so Kyron would fail to render that video. Change its layout in Kyron Studio, then run QA again. This theme offers: Text Left, Centered Text, Text Bottom, Image Left, Full Image.`,
    ]);

    const kyronScene = trigonometry({
      activities: [
        reviewActivity("510338", "Modeling Measurements", "lecture", [reviewScene("620180", { layout: "image_info" })]),
      ],
    });

    expect(renderBlockers(kyronScene)).toEqual([
      `Scene 1 (Scene 620180) in "Modeling Measurements" uses the layout "Picture and text", which this course's theme cannot draw, so Kyron would fail to render that video. Change its layout in Kyron Studio, then run QA again. This theme offers: Text Left, Centered Text, Text Bottom, Image Left, Full Image.`,
    ]);
    // A repaired course with its pages in place renders.
    const repaired = trigonometry();

    repaired.activities[2].scenes[1] = templatePage("620205", "closing");
    expect(renderBlockers(repaired)).toEqual([]);
    // Even when the theme's layouts could not be read, a template page in
    // another layout holds the render.
    expect(renderBlockers(trigonometry({ themeLayouts: undefined }))).toHaveLength(1);
  });
});

describe("QA's slide check on the course's review copy", () => {
  const rubric = { criteria: [] } as unknown as QaRubricPack;

  async function check(review: KyronCourseReview | undefined) {
    const parsed = parseLessonPacket({ ...EXAMPLE_LESSON_PACKET, activities: EXAMPLE_LESSON_PACKET.activities.slice(0, 1) });

    if (!parsed.ok) {
      throw new Error("packet should parse");
    }

    const base = parsed.packet.activities[0];
    // QA's copy leaves the template's pages out, as mapKyronActivity does.
    const packet = {
      ...parsed.packet,
      activities: ["510338", "510346"].map((id) => ({ ...base, id, scenes: undefined })),
      ...(review ? { review } : {}),
    };
    const snapshot = buildSnapshot({ createdBy: "t", lessonId: "l", packet, source: "kyron_mcp" });

    return evaluateStructure({ snapshot, rubric, activityIds: null });
  }

  const setup = (result: Awaited<ReturnType<typeof check>>) =>
    result.findings
      .filter((finding) => finding.criterionId === "structure.scene-setup")
      .map((finding) => [finding.activityId, finding.fieldPath, finding.severity, Boolean(finding.escalationReason)]);

  it("flags the template's closing page the theme cannot draw and its missing opening page", async () => {
    const result = await check(trigonometry());

    expect(setup(result)).toEqual([
      ["510338", "template.opening", "major", true],
      ["510346", "scenes.620205.layout", "major", true],
    ]);
    expect(result.findings.find((finding) => finding.fieldPath === "scenes.620205.layout")?.rationale).toBe(
      `The template's closing page: It uses the "Full picture" layout instead of Full Image, which the template's theme may not draw, so Kyron could fail to render the activity's video.`,
    );
    expect(
      result.checks.filter((item) => item.criterionId === "structure.scene-setup").map((item) => [item.activityId, item.status]),
    ).toEqual([
      ["510338", "fail"],
      ["510346", "fail"],
    ]);
  });

  it("asks the person to pick one of the theme's layouts for a Kyron scene", async () => {
    const review = trigonometry();

    review.activities[0].scenes[0] = reviewScene("620180", { layout: "image_info" });
    review.activities[2].scenes[1] = templatePage("620205", "closing");
    review.activities[0].scenes.unshift(templatePage("1", "opening"));

    const result = await check(review);
    const found = result.findings.filter((finding) => finding.criterionId === "structure.scene-setup");

    expect(found.map((finding) => finding.fieldPath)).toEqual(["scenes.620180.layout"]);
    expect(found[0].escalationReason).toContain(
      "Pick one of the theme's layouts for this scene in Kyron Studio (Text Left, Centered Text, Text Bottom, Image Left, Full Image).",
    );
  });

  it("flags a template page without its picture, and keeps two problems of one page apart", async () => {
    const review = trigonometry();

    review.activities[0].scenes.unshift(templatePage("1", "opening", { media: { hasPicture: false, generationFailed: false } }));
    review.activities[2].scenes[1] = templatePage("620205", "closing", {
      layout: "full_bleed_image",
      media: { hasPicture: false, generationFailed: false },
    });

    expect(setup(await check(review))).toEqual([
      ["510338", "scenes.1.setup", "major", true],
      ["510346", "scenes.620205.layout", "major", true],
      ["510346", "scenes.620205.setup", "major", true],
    ]);
  });

  it("judges the template's pages even when the theme's layouts are unknown, and says nothing without a review", async () => {
    const review = trigonometry({ themeLayouts: undefined });

    // A Kyron scene in an older layout is not judged without the list.
    review.activities[0].scenes[0] = reviewScene("620180", { layout: "image_info" });

    expect(setup(await check(review))).toEqual([
      ["510338", "template.opening", "major", true],
      ["510346", "scenes.620205.layout", "major", true],
    ]);
    expect(setup(await check(undefined))).toEqual([]);
  });

  it("keeps the review's fingerprint whether or not the theme's layouts were read", () => {
    expect(reviewFingerprint(trigonometry())).toBe(reviewFingerprint(trigonometry({ themeLayouts: undefined })));
  });
});
