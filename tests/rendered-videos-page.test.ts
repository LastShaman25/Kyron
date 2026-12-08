import { describe, expect, it } from "vitest";

import {
  captionLabel,
  formatVideoLength,
  reRendering,
  renderNotice,
  renderView,
  reviewPageTitle,
  videoAnchor,
  videosSummary,
  videoTopics,
} from "@/features/template-review/render-view";
import { courseSteps } from "@/features/template-review/steps";
import { finishedRender, isNarratedVideoPart, narratedVideoParts } from "@/lib/rendered-videos";
import type {
  DraftWorkspace,
  KyronCourseReview,
  KyronReviewActivity,
  KyronReviewScene,
  QaMediaCheck,
  QaRenderedVideo,
  QaRenderOutcome,
  QaRun,
  QaRunDetailResponse,
} from "@/types/api";

const approved = {
  status: "approved",
  requestedAt: "",
  snapshotId: "s",
  decidedBy: "CPE Admin",
  decidedAt: "",
  rendersAllowed: 2,
} as const;
const checked: QaMediaCheck = { fileName: "Kyron captions", byteSize: 1, source: "kyron_mcp", status: "checked", transcript: "", message: null };
const failedMedia: QaMediaCheck = { ...checked, fileName: "Kyron render", status: "failed", message: "Kyron could not render the video." };

function outcome(
  status: QaRenderOutcome["status"],
  render = 1,
  failedActivityIds: string[] = [],
  snapshotId = "s",
): QaRenderOutcome {
  return { status, render, at: "2026-12-07T12:00:00.000Z", failedActivityIds, snapshotId };
}

type RunFields = Pick<
  QaRun,
  "source" | "target" | "stage" | "renderApproval" | "renderOutcome" | "media" | "videoRequests" | "currentStep" | "snapshotId"
>;

function run(overrides: Partial<RunFields> = {}): RunFields {
  return {
    source: "kyron_mcp",
    target: "lesson",
    stage: "verified",
    renderApproval: approved,
    renderOutcome: outcome("done"),
    media: checked,
    videoRequests: 1,
    currentStep: null,
    snapshotId: "s",
    ...overrides,
  };
}

function detail(overrides: Partial<RunFields> = {}, pendingStepCount = 0) {
  return { run: run(overrides) as QaRun, pendingStepCount } as Pick<QaRunDetailResponse, "run" | "pendingStepCount">;
}

function scene(id: string, part: string, narration: string | null, partLabel = "Lecture video"): KyronReviewScene {
  return {
    id,
    part,
    partLabel,
    title: null,
    onScreenText: null,
    narration,
    layout: "image_left",
    avatarStyle: "circular",
    imageFit: null,
    formatPage: null,
    media: { hasPicture: false, generationFailed: false },
  };
}

function activity(id: string, sectionId: number | null, scenes: KyronReviewScene[], kyronType = "lecture"): KyronReviewActivity {
  return {
    id,
    name: `Asset ${id}`,
    kyronType,
    typeLabel: "Lecture",
    sectionId,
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

function review(): KyronCourseReview {
  const section = (id: number, position: number, topic: string) => ({
    id,
    position,
    topic,
    objectives: [],
    understandings: [],
    essentialQuestions: [],
  });

  return {
    lessonFields: [],
    presentation: [],
    sections: [section(1, 1, "What is a PDE?"), section(2, 2, "Linearity"), section(3, 3, "No videos here")],
    misconceptions: [],
    vocabulary: [],
    activities: [
      activity("101", 1, [scene("1", "lecture_video", "Intro narration.")]),
      activity("102", 2, [
        scene("2", "lecture_video", "Linear means…"),
        scene("3", "question_video", "Is this linear?", "Question video"),
        scene("4", "wait_video", null, "Waiting video"),
      ]),
      activity("103", 3, [scene("5", "question_video", "  ")]),
      activity("104", null, [scene("6", "activity_question_video", "Explain it.", "Activity question video")]),
    ],
  };
}

function video(activityId: string, part: string, status: QaRenderedVideo["status"] = "ready"): QaRenderedVideo {
  return { activityId, part, status, durationSeconds: null, captionLanguages: [] };
}

describe("when a course's rendered videos are shown", () => {
  it("once its render finished, also when some videos failed or it did not finish", () => {
    expect(finishedRender(run())).toEqual({ status: "done", render: 1, failedActivityIds: [], snapshotId: "s" });
    expect(finishedRender(run({ renderOutcome: outcome("failed", 1, ["102"]), media: failedMedia }))).toEqual({
      status: "failed",
      render: 1,
      failedActivityIds: ["102"],
      snapshotId: "s",
    });
    expect(finishedRender(run({ renderOutcome: outcome("unfinished"), media: failedMedia }))?.status).toBe("unfinished");
  });

  it("not before an approved render finished, while a re-render runs, or after a request that failed", () => {
    expect(finishedRender(run({ renderOutcome: null, media: null, videoRequests: 1, currentStep: "video_poll" }))).toBeNull();
    expect(finishedRender(run({ renderOutcome: outcome("not_sent"), media: failedMedia }))).toBeNull();
    expect(finishedRender(run({ currentStep: "video_request" }))).toBeNull();
    expect(finishedRender(run({ renderApproval: { ...approved, status: "pending" } }))).toBeNull();
    expect(finishedRender(run({ source: "manual" }))).toBeNull();
    expect(finishedRender(run({ target: "course_setup" }))).toBeNull();
  });

  it("for a render from before its result was recorded, once its narration check did not fail", () => {
    expect(finishedRender(run({ renderOutcome: undefined }))).toEqual({ status: "done", render: 1, failedActivityIds: [], snapshotId: null });
    expect(finishedRender(run({ renderOutcome: undefined, media: { ...checked, status: "pending" } }))?.status).toBe("done");
    expect(finishedRender(run({ renderOutcome: undefined, media: failedMedia }))).toBeNull();
    expect(finishedRender(run({ renderOutcome: undefined, videoRequests: 0 }))).toBeNull();
  });

  it("lists the narrated videos of the approved course, in course order", () => {
    expect(narratedVideoParts(review())).toEqual([
      { activityId: "101", part: "lecture_video" },
      { activityId: "102", part: "lecture_video" },
      { activityId: "102", part: "question_video" },
      { activityId: "104", part: "activity_question_video" },
    ]);
    expect(isNarratedVideoPart("lecture_video")).toBe(true);
    expect(isNarratedVideoPart("wait_video")).toBe(false);
    expect(isNarratedVideoPart(null)).toBe(false);
  });
});

describe("the course page once the videos are shown", () => {
  it("shows the videos, says when QA still checks their narration, and titles the page by them", () => {
    expect(renderView(detail())).toMatchObject({ kind: "videos", checkingNarration: false });
    expect(renderView(detail({ media: { ...checked, status: "pending" }, currentStep: "media_check", stage: "media_check" }, 2))).toMatchObject({
      kind: "videos",
      checkingNarration: true,
    });
    expect(renderView(detail({ renderOutcome: null, media: null, currentStep: "video_poll" }, 1))).toEqual({ kind: "course" });

    expect(reviewPageTitle("PDEs", renderView(detail()))).toBe("Videos: PDEs");
    expect(reviewPageTitle("", { kind: "course" })).toBe("Check: Untitled draft");
  });

  it("knows a re-render from the first render", () => {
    expect(reRendering(detail({ renderOutcome: null, media: null, videoRequests: 0, currentStep: "video_request" }, 2))).toBe(false);
    expect(reRendering(detail({ renderOutcome: null, media: null, videoRequests: 1, currentStep: "video_poll" }, 2))).toBe(false);
    expect(reRendering(detail({ videoRequests: 1, currentStep: "video_request" }, 2))).toBe(true);
    expect(reRendering(detail({ renderOutcome: null, media: null, videoRequests: 2, currentStep: "video_poll" }, 2))).toBe(true);
    expect(reRendering(detail({ videoRequests: 2 }, 0))).toBe(false);
  });

  it("groups the videos by topic in course order, naming the part when an asset has several", () => {
    const topics = videoTopics(review(), [
      video("101", "lecture_video"),
      video("102", "lecture_video"),
      video("102", "question_video", "failed"),
      video("104", "activity_question_video", "missing"),
      // Not in the course copy: left out.
      video("999", "lecture_video"),
    ]);

    expect(
      topics.map((topic) => [topic.title, topic.position, topic.items.map((item) => [item.video.activityId, item.partLabel, item.showPart, item.anchor])]),
    ).toEqual([
      ["What is a PDE?", 1, [["101", "Lecture video", false, "video-101-lecture_video"]]],
      [
        "Linearity",
        2,
        [
          ["102", "Lecture video", true, "video-102-lecture_video"],
          ["102", "Question video", true, "video-102-question_video"],
        ],
      ],
      ["Other assets", null, [["104", "Activity question video", false, "video-104-activity_question_video"]]],
    ]);
    expect(videoAnchor("1 2", "lecture_video")).toBe("video-1-2-lecture_video");
  });

  it("sums the videos up and formats their lengths", () => {
    expect(videosSummary([video("1", "lecture_video"), video("2", "lecture_video")])).toBe("2 videos, all rendered");
    expect(
      videosSummary([video("1", "lecture_video"), video("2", "lecture_video", "failed"), video("3", "lecture_video", "rendering")]),
    ).toBe("3 videos: 1 rendered, 1 still rendering, 1 not rendered");
    expect(videosSummary([])).toBe("No narrated videos");

    expect(formatVideoLength(59.83)).toBe("1:00");
    expect(formatVideoLength(725)).toBe("12:05");
    expect(formatVideoLength(3723)).toBe("1:02:03");
    expect(formatVideoLength(null)).toBeNull();
    expect(formatVideoLength(0)).toBeNull();
    expect(captionLabel("en")).toBe("English");
  });

  it("says why videos are missing, and nothing once every video rendered and QA is done", () => {
    const shown = (overrides: Partial<RunFields>, pending = 0) => {
      const view = renderView(detail(overrides, pending));

      if (view.kind !== "videos") {
        throw new Error("The videos should be shown.");
      }

      return renderNotice(view);
    };

    expect(shown({})).toBeNull();
    expect(shown({ media: { ...checked, status: "pending" } }, 2)?.text).toContain("checking each video's narration");
    expect(shown({ renderOutcome: outcome("failed"), media: failedMedia })).toMatchObject({ tone: "warning" });
    expect(shown({ renderOutcome: outcome("unfinished"), media: failedMedia })?.text).toContain("did not finish");
    // QA fixed the narration (a newer copy of the course), then stopped before the re-render.
    expect(shown({ stage: "blocked", snapshotId: "s2" })).toMatchObject({
      tone: "warning",
      text: expect.stringContaining("they do not show that change"),
    });
    // Stopped without a fix: nothing to warn about.
    expect(shown({ stage: "blocked" })).toBeNull();
    // The re-render has the fix, also when QA stopped after it (its captions could not be read).
    const rerendered = { snapshotId: "s2", renderOutcome: outcome("done", 2, [], "s2"), videoRequests: 2 };

    expect(shown(rerendered)).toBeNull();
    expect(shown({ ...rerendered, stage: "blocked" })).toBeNull();
    // A run from before the copy was recorded never warns.
    expect(shown({ stage: "blocked", snapshotId: "s2", renderOutcome: { ...outcome("done"), snapshotId: null } })).toBeNull();
  });
});

describe("step 5 once the videos are rendered", () => {
  const workspace = { id: "ws-1", sourceText: "Teach PDEs", courseSetupCalibration: null, kyronDraftId: 14826 } as Pick<
    DraftWorkspace,
    "id" | "sourceText" | "courseSetupCalibration" | "kyronDraftId"
  >;
  const step5 = (overrides: Partial<RunFields>) => courseSteps({ draftStatus: "done", lessonRun: run(overrides), workspace })[4];

  it("says the videos are ready once QA is done with them", () => {
    expect(step5({})).toMatchObject({ state: "done", detail: "Videos ready" });
  });

  it("stays current while QA checks the narration, or fixes it to render again", () => {
    expect(step5({ stage: "media_check", media: { ...checked, status: "pending" }, currentStep: "media_check" })).toMatchObject({
      state: "current",
      detail: "Rendered; QA is checking the narration",
    });
    // The narration check is done, but QA fixes the script and renders once more.
    expect(step5({ stage: "repairing", currentStep: "revise" })).toMatchObject({ state: "current" });
    expect(step5({ stage: "video", renderOutcome: null, media: null, currentStep: "video_poll" })).toMatchObject({
      state: "current",
      detail: "Rendering in Kyron",
    });
  });

  it("says how a render that did not work out ended", () => {
    expect(step5({ stage: "incomplete", renderOutcome: outcome("failed"), media: failedMedia })).toMatchObject({
      state: "attention",
      detail: "Kyron could not render every video",
    });
    expect(step5({ stage: "incomplete", renderOutcome: outcome("not_sent"), media: failedMedia }).detail).toBe("The render request failed");
    expect(step5({ stage: "incomplete", renderOutcome: outcome("unfinished"), media: failedMedia }).detail).toBe("The render did not finish");
    // A re-render that was never sent: the first render's check stays, but QA stopped.
    expect(step5({ stage: "blocked" })).toMatchObject({ state: "attention", detail: "QA stopped after the render" });
    // Kyron rendered every video, but QA could not read the captions to check them.
    expect(step5({ stage: "incomplete", media: failedMedia })).toMatchObject({
      state: "attention",
      detail: "Rendered; QA could not check the narration",
    });
  });
});
