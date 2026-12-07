import { describe, expect, it } from "vitest";

import { finalStageMessage, kyronStopFollowUp } from "@/features/qa/labels";
import {
  approvalEffect,
  approvalHeader,
  approvalNeedsKyron,
  approvalView,
  awaitsKyronRestart,
  canRenderNow,
  changedAfterApproval,
  renderingOffNotice,
  showsCourse,
  stoppedForKyronSignIn,
  writeBlockedNotice,
  writeNoticeFor,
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

  it("says plainly what approving does on this site, and why nothing renders", () => {
    expect(approvalEffect(true)).toBe("Approving renders the videos in Kyron and uses Kyron credits.");
    expect(approvalEffect(false)).toBe(
      "Video rendering is off on this site, so approving records your approval and renders nothing.",
    );
    expect(approvalEffect(false, "QA_KYRON_VIDEO")).toBe(
      "Video rendering is off on this site, so approving records your approval and renders nothing.",
    );
    // The Kyron connection, not a site switch, keeps it from rendering.
    // Approving reads the course from Kyron, so without a connection it cannot be saved.
    expect(approvalEffect(false, "kyron_not_connected")).toBe(
      "Kyron is not connected, so the course cannot be approved until the admin connects it on the Kyron page.",
    );
    expect(approvalEffect(false, "kyron_access")).toBe(
      "The Kyron connection has no write permission, so approving records your approval and renders nothing.",
    );
  });

  it("tells a check stopped for the Kyron sign-in once, until QA works on it again", () => {
    expect(stoppedForKyronSignIn(detail({ run: { stage: "blocked", stopCause: "kyron_sign_in" } }))).toBe(true);
    expect(stoppedForKyronSignIn(detail({ pendingStepCount: 1, run: { stopCause: "kyron_sign_in" } }))).toBe(false);
    expect(stoppedForKyronSignIn(detail({ run: { stage: "blocked", stopCause: null } }))).toBe(false);
    expect(stoppedForKyronSignIn(detail({ run: { stage: "blocked" } }))).toBe(false);
  });

  it("says what happens next to a check stopped for the Kyron sign-in, and never promises a restart that will not come", () => {
    expect(kyronStopFollowUp("on_connect")).toBe(
      "QA checks the course again by itself once the admin connects Kyron on the Kyron page.",
    );
    expect(kyronStopFollowUp("starting")).toBe(
      "Kyron is connected now, so QA starts the check again by itself within a few minutes.",
    );
    expect(kyronStopFollowUp("replaced")).toBe("QA has since started a newer check of this course.");
    expect(kyronStopFollowUp("run_again")).toBe(
      "It stopped too long ago to start again by itself: once Kyron is connected, Run QA again checks the course.",
    );
    expect(kyronStopFollowUp(null)).toBe("");
  });

  it("adds the next step to the message of a check stopped for the Kyron sign-in, wherever it is shown", () => {
    const stopped = (restart: QaRunDetailResponse["kyronRestart"], pendingStepCount = 0) => ({
      ...detail({ pendingStepCount, run: { stage: "blocked", stopCause: "kyron_sign_in", stageMessage: "QA stopped: Kyron is not connected." } }),
      kyronRestart: restart,
    });

    expect(finalStageMessage(stopped("on_connect"))).toBe(
      "QA stopped: Kyron is not connected. QA checks the course again by itself once the admin connects Kyron on the Kyron page.",
    );
    expect(finalStageMessage(stopped(null))).toBe("QA stopped: Kyron is not connected.");
    // Any other run keeps its own message.
    expect(finalStageMessage({ ...detail({ run: { stage: "blocked", stageMessage: "Out of budget." } }), kyronRestart: null })).toBe(
      "Out of budget.",
    );

    // An open page looks for the new check while one is starting, or has just started.
    expect(awaitsKyronRestart(stopped("starting"))).toBe(true);
    expect(awaitsKyronRestart(stopped("replaced"))).toBe(true);
    expect(awaitsKyronRestart(stopped("on_connect"))).toBe(false);
    expect(awaitsKyronRestart(stopped("run_again"))).toBe(false);
  });

  it("says what approving does only while there is something to approve, and says Kyron is not connected once", () => {
    type Blocks = Partial<Pick<QaRunDetailResponse, "contentWritable" | "writeBlockedBy" | "videoBlockedBy" | "videoRenderingOn">>;
    const notConnected: Blocks = {
      contentWritable: false,
      writeBlockedBy: "kyron_not_connected",
      videoBlockedBy: "kyron_not_connected",
      videoRenderingOn: false,
    };
    const card = (run: Partial<QaRun>, pendingStepCount = 0, blocks: Blocks = notConnected) => ({
      ...detail({ pendingStepCount, run, videoRenderingOn: blocks.videoRenderingOn ?? false }),
      contentWritable: blocks.contentWritable ?? false,
      writeBlockedBy: blocks.writeBlockedBy ?? null,
      videoBlockedBy: blocks.videoBlockedBy ?? null,
    });
    const NOT_APPROVABLE =
      "Kyron is not connected, so the course cannot be approved until the admin connects it on the Kyron page.";

    // Waiting for approval: the header says it, and the write notice is not repeated.
    expect(approvalHeader(card({ renderApproval: approval() }))).toBe(NOT_APPROVABLE);
    expect(writeNoticeFor(card({ renderApproval: approval() }))).toBeNull();
    expect(approvalHeader(card({}, 2))).toBe(NOT_APPROVABLE);
    expect(writeNoticeFor(card({}, 2))).toBeNull();

    // An approved course never reads "cannot be approved".
    const approved = card({ renderApproval: approval({ status: "approved" }) });

    expect(approvalHeader(approved)).toBeNull();
    expect(writeNoticeFor(approved)).toBeNull();

    // Stopped for the Kyron sign-in: its own message says it all.
    const signInStop = card({ stage: "blocked", stopCause: "kyron_sign_in" });

    expect(approvalHeader(signInStop)).toBeNull();
    expect(writeNoticeFor(signInStop)).toBeNull();

    // Stopped for something else while Kyron is not connected: the notice is the only mention.
    expect(writeNoticeFor(card({ stage: "blocked" }))).toBe(writeBlockedNotice("kyron_not_connected"));

    // Connected without write permission: the header blames the permission, the notice explains the fixes.
    const readOnly = card({ renderApproval: approval() }, 0, { writeBlockedBy: "kyron_access", videoBlockedBy: "kyron_access" });

    expect(approvalHeader(readOnly)).toBe(
      "The Kyron connection has no write permission, so approving records your approval and renders nothing.",
    );
    expect(writeNoticeFor(readOnly)).toBe(writeBlockedNotice("kyron_access"));

    // Everything allowed: what approving costs, and no notice.
    const allowed = card({ renderApproval: approval() }, 0, { contentWritable: true, writeBlockedBy: undefined, videoBlockedBy: undefined, videoRenderingOn: true });

    expect(approvalHeader(allowed)).toBe("Approving renders the videos in Kyron and uses Kyron credits.");
    expect(writeNoticeFor(allowed)).toBeNull();
  });

  it("keeps approving off while Kyron is not connected, whichever cause is named", () => {
    expect(approvalNeedsKyron({ writeBlockedBy: "kyron_not_connected", videoBlockedBy: "kyron_not_connected" })).toBe(true);
    // A site switch can be named first for rendering; approving still needs Kyron.
    expect(approvalNeedsKyron({ writeBlockedBy: "kyron_not_connected", videoBlockedBy: "QA_KYRON_VIDEO" })).toBe(true);
    expect(approvalNeedsKyron({ writeBlockedBy: "kyron_access", videoBlockedBy: "kyron_access" })).toBe(false);
    expect(approvalNeedsKyron({ writeBlockedBy: "QA_KYRON_WRITES", videoBlockedBy: "QA_KYRON_WRITES" })).toBe(false);
    expect(approvalNeedsKyron({ writeBlockedBy: null, videoBlockedBy: null })).toBe(false);
  });

  it("says Kyron is not connected, and never blames a missing permission or a switch for it", () => {
    expect(writeBlockedNotice("kyron_not_connected")).toBe(
      "Kyron is not connected, so QA cannot read or fix this course now. The admin connects Kyron on the Kyron page.",
    );
    expect(renderingOffNotice("kyron_not_connected")).toBe(
      "Video rendering is off: Kyron is not connected, so nothing was rendered. Once the admin connects Kyron on the Kyron page, you can render the videos from here.",
    );

    for (const text of [
      writeBlockedNotice("kyron_not_connected"),
      renderingOffNotice("kyron_not_connected"),
      approvalEffect(false, "kyron_not_connected"),
    ]) {
      expect(text).not.toMatch(/write permission|on this site|QA_KYRON/);
    }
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
