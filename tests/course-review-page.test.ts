import { describe, expect, it } from "vitest";

import {
  approvalEffect,
  approvalView,
  canRenderNow,
  changedAfterApproval,
  renderingOffNotice,
  showsCourse,
  writeBlockedNotice,
} from "@/features/template-review/approval-state";
import {
  formatPageLabel,
  misconceptionTarget,
  pictureAttemptUrl,
  presentationLabel,
  reviewTopics,
  sceneParts,
  showsFormatBackground,
  videoFormatLine,
} from "@/features/template-review/course-review-model";
import { formatBackgroundUrl, scenePictureUrl } from "@/features/qa/api";
import { sceneSetupLine } from "@/features/template-review/scene-setup";
import type {
  KyronCourseReview,
  KyronReviewActivity,
  KyronReviewScene,
  QaRenderApproval,
  QaRun,
  QaRunDetailResponse,
  QaVideoFormatResult,
} from "@/types/api";

function scene(id: string, overrides: Partial<KyronReviewScene> = {}): KyronReviewScene {
  return {
    id,
    part: "lecture_video",
    partLabel: "Lecture video",
    title: null,
    onScreenText: null,
    narration: "A partial differential equation relates partial derivatives.",
    layout: "image_info",
    avatarStyle: "circular",
    imageFit: null,
    formatPage: null,
    media: { hasPicture: false, generationFailed: false },
    ...overrides,
  };
}

function activity(id: string, overrides: Partial<KyronReviewActivity> = {}): KyronReviewActivity {
  return {
    id,
    name: `Asset ${id}`,
    kyronType: "lecture",
    typeLabel: "Lecture",
    sectionId: 64011,
    script: null,
    question: null,
    explanation: null,
    modelAnswer: null,
    options: [],
    modelAnswers: [],
    questionBank: [],
    knowledge: [],
    scenes: [],
    ...overrides,
  };
}

function review(overrides: Partial<KyronCourseReview> = {}): KyronCourseReview {
  return {
    lessonFields: [{ label: "Name", value: "PDEs" }],
    presentation: [
      { label: "Slide template", value: "Custom background" },
      { label: "Primary color", value: "#9D1535" },
    ],
    sections: [
      { id: 64011, position: 1, topic: "PDE Order and Linearity", objectives: ["Classify PDEs."], understandings: [], essentialQuestions: [] },
      { id: 64012, position: 2, topic: null, objectives: [], understandings: [], essentialQuestions: ["Why do boundaries matter?"] },
    ],
    misconceptions: [],
    vocabulary: [],
    activities: [
      activity("504101", {
        name: "Introduction",
        kyronType: "introduction",
        scenes: [
          scene("1", { title: "Course opening page", formatPage: "opening", layout: "full_bleed_image", avatarStyle: "invisible" }),
          scene("2"),
        ],
      }),
      activity("504108", { name: "Which is linear?", kyronType: "multiple_choice_learning", sectionId: 64012 }),
      activity("504120", { name: "Talk it through", kyronType: "clarifying_conversation", sectionId: null }),
      activity("504130", {
        name: "Conclusion",
        kyronType: "conclusion",
        sectionId: 64012,
        scenes: [scene("9", { title: "Course closing page", formatPage: "closing" })],
      }),
    ],
    ...overrides,
  };
}

const cpe: QaVideoFormatResult = { format: "cpe", status: "applied", message: null, at: "2026-11-13T00:00:00.000Z" };

describe("course review on Check content & scenes", () => {
  it("lists every topic in lesson order, each with its assets, and assets of no known topic last", () => {
    const topics = reviewTopics(review());

    expect(topics.map((topic) => [topic.title, topic.assets.map((asset) => [asset.activity.id, asset.kindLabel, asset.anchor])])).toEqual([
      ["PDE Order and Linearity", [["504101", "Video", "asset-504101"]]],
      ["Topic 2", [["504108", "Practice / quiz", "asset-504108"], ["504130", "Video", "asset-504130"]]],
      ["Other assets", [["504120", "Activity", "asset-504120"]]],
    ]);
    expect(topics[1].section?.essentialQuestions).toEqual(["Why do boundaries matter?"]);
    expect(topics[2].section).toBeNull();
  });

  it("keeps a topic without assets, since its objectives are course content", () => {
    const topics = reviewTopics(review({ activities: [activity("504200", { sectionId: 99999 })] }));

    expect(topics.map((topic) => [topic.title, topic.assets.length])).toEqual([
      ["PDE Order and Linearity", 0],
      ["Topic 2", 0],
      ["Other assets", 1],
    ]);
  });

  it("groups an asset's scenes by the video they belong to, in playback order", () => {
    const parts = sceneParts([
      scene("1"),
      scene("2", { part: "question_video", partLabel: "Question video" }),
      scene("3"),
    ]);

    expect(parts.map((part) => [part.label, part.scenes.map((item) => item.id)])).toEqual([
      ["Lecture video", ["1", "3"]],
      ["Question video", ["2"]],
    ]);
  });

  it("says which parts of the CPE or Stevens template are in the course", () => {
    expect(videoFormatLine(review(), cpe)).toBe(
      "CPE template: background page behind every scene; opening page at the start of the course; closing page at the end of the course.",
    );

    const noClosing = review({ activities: review().activities.slice(0, 1) });

    expect(videoFormatLine(noClosing, { ...cpe, format: "stevens" })).toBe(
      "Stevens template: background page behind every scene; opening page at the start of the course. Missing: closing page at the end of the course.",
    );
  });

  it("says when the chosen template is not in the course, and says nothing when none was chosen", () => {
    const plain = review({ presentation: [], activities: [activity("504101")] });

    expect(videoFormatLine(plain, { ...cpe, status: "failed", message: "Kyron refused the upload." })).toBe(
      "CPE template: not in this course. Kyron refused the upload.",
    );
    expect(videoFormatLine(plain, null)).toBeNull();
    // A course whose pages were added by an earlier check still says what it has.
    expect(videoFormatLine(review(), null)).toMatch(/^Template: background page/);
  });

  it("offers the template's background page only once this check put it in the course", () => {
    expect(showsFormatBackground(review(), cpe)).toBe(true);
    expect(showsFormatBackground(review(), { ...cpe, status: "already_applied" })).toBe(true);
    // The background is in even when a page has no place.
    expect(showsFormatBackground(review(), { ...cpe, status: "incomplete" })).toBe(true);
    expect(showsFormatBackground(review(), { ...cpe, status: "skipped" })).toBe(false);
    expect(showsFormatBackground(review(), { ...cpe, status: "failed" })).toBe(false);
    expect(showsFormatBackground(review(), null)).toBe(false);
    expect(showsFormatBackground(review({ presentation: [{ label: "Slide template", value: "Doodle" }] }), cpe)).toBe(false);
  });

  it("calls Kyron's slide setting the slide style, keeping 'template' for the CPE/Stevens pages", () => {
    expect(presentationLabel("Slide template")).toBe("Slide style");
    expect(presentationLabel("Avatar")).toBe("Avatar");
  });

  it("asks the server again for a picture after Try again", () => {
    const scene = scenePictureUrl("run-1", "506133", "613945");
    const background = formatBackgroundUrl("run-1");

    expect(scene).toBe("/api/qa/runs/run-1/scene-picture?activity=506133&scene=613945");
    expect(pictureAttemptUrl(scene, 0)).toBe(scene);
    expect(pictureAttemptUrl(scene, 2)).toBe(`${scene}&try=2`);
    expect(pictureAttemptUrl(background, 0)).toBe("/api/qa/runs/run-1/format-background");
    expect(pictureAttemptUrl(background, 1)).toBe("/api/qa/runs/run-1/format-background?try=1");
  });

  it("labels the template's opening and closing pages", () => {
    expect(formatPageLabel("opening", cpe)).toBe("CPE template opening page");
    expect(formatPageLabel("closing", null)).toBe("Template closing page");
  });

  it("names the asset a lesson misconception sends the learner to", () => {
    const course = review();

    expect(misconceptionTarget({ name: "Order", description: null, targetActivityId: 504108 }, course)).toBe(
      "Remediation: Which is linear?",
    );
    expect(misconceptionTarget({ name: "Order", description: null, targetActivityId: 999 }, course)).toBe(
      "Remediation: activity 999 (an alternate path)",
    );
    expect(misconceptionTarget({ name: "Order", description: null, targetActivityId: null }, course)).toBeNull();
  });

  it("describes each scene's setup, and nothing for scenes read before the setup was kept", () => {
    expect(
      sceneSetupLine({ layout: "full_bleed_image", avatarStyle: "invisible", hasPicture: true, imageFit: "cover" }),
    ).toBe("Layout: Full picture · Avatar: hidden · Picture: yes, cover");
    // Kyron's layouts today, as Kyron Studio names them.
    expect(sceneSetupLine({ layout: "image_full", avatarStyle: "invisible", hasPicture: true, imageFit: "cover" })).toBe(
      "Layout: Full Image · Avatar: hidden · Picture: yes, cover",
    );
    expect(sceneSetupLine({ layout: "text_center", avatarStyle: "circular" })).toBe(
      "Layout: Centered Text · Avatar: circular · Picture: no",
    );
    expect(sceneSetupLine({ layout: null, hasPicture: false, generationFailed: true })).toBe(
      "Layout: none · Picture: no · Kyron could not generate this scene",
    );
    expect(sceneSetupLine({ layout: "two_column", avatarStyle: "circular" })).toBe(
      "Layout: two column · Avatar: circular · Picture: no",
    );
    expect(sceneSetupLine({ layout: undefined, hasPicture: true })).toBeNull();
  });

  it("holds no link in anything it derives from the course", () => {
    const course = review();
    const derived = JSON.stringify([reviewTopics(course), videoFormatLine(course, cpe), sceneParts(course.activities[0].scenes)]);

    expect(derived).not.toMatch(/https?:/);
  });
});

function approval(overrides: Partial<QaRenderApproval> = {}): QaRenderApproval {
  return {
    status: "pending",
    requestedAt: "2026-11-13T00:00:00.000Z",
    snapshotId: "snap-1",
    decidedBy: null,
    decidedAt: null,
    rendersAllowed: 2,
    ...overrides,
  };
}

function detail({
  pendingStepCount = 0,
  run = {},
  videoRenderingOn = true,
}: {
  pendingStepCount?: number;
  run?: Partial<QaRun>;
  videoRenderingOn?: boolean;
} = {}): Pick<QaRunDetailResponse, "run" | "pendingStepCount" | "videoRenderingOn"> {
  return {
    run: { id: "run-1", snapshotId: "snap-1", renderApproval: null, media: null, ...run } as QaRun,
    pendingStepCount,
    videoRenderingOn,
  };
}

describe("approval on Check content & scenes", () => {
  it("shows the course only once QA has asked for the approval and is not working on it again", () => {
    expect(approvalView(detail({ pendingStepCount: 2 }))).toBe("working");
    expect(showsCourse(detail({ pendingStepCount: 2 }))).toBe(false);
    // A pending approval while QA works again (a newer one may replace it).
    expect(approvalView(detail({ pendingStepCount: 1, run: { renderApproval: approval() } }))).toBe("working");
    expect(showsCourse(detail({ pendingStepCount: 1, run: { renderApproval: approval() } }))).toBe(false);
    expect(approvalView(detail({ run: { renderApproval: approval() } }))).toBe("pending");
    expect(showsCourse(detail({ run: { renderApproval: approval() } }))).toBe(true);
    // Rendering after the approval still shows what was approved.
    expect(showsCourse(detail({ pendingStepCount: 1, run: { renderApproval: approval({ status: "approved" }) } }))).toBe(true);
    expect(approvalView(detail())).toBe("none");
    expect(showsCourse(detail())).toBe(false);
  });

  it("says plainly what approving does on this site", () => {
    expect(approvalEffect(true)).toBe("Approving renders the videos in Kyron and uses Kyron credits.");
    expect(approvalEffect(false)).toBe(
      "Video rendering is off on this site, so approving records your approval and renders nothing.",
    );
  });

  it("names a switch only when a switch stops QA, and otherwise sends the admin to reconnect Kyron", () => {
    expect(writeBlockedNotice("QA_KYRON_WRITES")).toBe(
      "QA cannot write to this course on this site (QA_KYRON_WRITES), so it could not apply its fixes; the QA record lists them.",
    );
    expect(writeBlockedNotice("kyron_access")).toBe(
      "QA cannot write to this course: the Kyron connection has no write permission, so QA could not apply its fixes; the QA record lists them. The admin can reconnect Kyron on the Kyron page.",
    );
    expect(writeBlockedNotice(null)).toBe("QA cannot write to this course, so it could not apply its fixes; the QA record lists them.");

    expect(renderingOffNotice("QA_KYRON_VIDEO")).toBe(
      "Video rendering is off on this site (QA_KYRON_VIDEO), so nothing was rendered. Once the admin turns it on, you can render the videos from here.",
    );
    expect(renderingOffNotice("QA_KYRON_WRITES")).toContain("(QA_KYRON_WRITES)");
    expect(renderingOffNotice("kyron_access")).toBe(
      "Video rendering is off: the Kyron connection has no write permission, so nothing was rendered. Once the admin reconnects Kyron on the Kyron page, you can render the videos from here.",
    );

    for (const text of [writeBlockedNotice("kyron_access"), renderingOffNotice("kyron_access")]) {
      expect(text).not.toContain("QA_KYRON");
    }
  });

  it("offers Render now only for a course approved while rendering was off, once rendering is on", () => {
    const approvedOff = { renderApproval: approval({ status: "approved", renderingOff: true }) };

    expect(canRenderNow(detail({ run: approvedOff }))).toBe(true);
    expect(canRenderNow(detail({ run: approvedOff, videoRenderingOn: false }))).toBe(false);
    expect(canRenderNow(detail({ run: { renderApproval: approval({ status: "approved" }) } }))).toBe(false);
    expect(canRenderNow(detail({ run: { renderApproval: approval() } }))).toBe(false);
    expect(
      canRenderNow(
        detail({
          run: {
            ...approvedOff,
            media: { fileName: "", byteSize: 0, source: "kyron_mcp", status: "pending", transcript: null, message: null },
          },
        }),
      ),
    ).toBe(false);
  });

  it("notes when QA changed the course after it was approved", () => {
    const approved = approval({ status: "approved", snapshotId: "snap-1" });

    expect(changedAfterApproval(detail({ run: { renderApproval: approved, snapshotId: "snap-2" } }))).toBe(true);
    expect(changedAfterApproval(detail({ run: { renderApproval: approved, snapshotId: "snap-1" } }))).toBe(false);
    // Before the approval a newer snapshot is simply a newer check.
    expect(changedAfterApproval(detail({ run: { renderApproval: approval(), snapshotId: "snap-2" } }))).toBe(false);
  });
});
