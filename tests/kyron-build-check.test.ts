import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  describeFailure,
  studioActivityUrl,
  summarizeStatusMessage,
  videoOnlyFailure,
} from "@/features/drafts/kyron-drafts/build-report";
import {
  draftGeneration,
  failuresChanged,
  parseBuildCheck,
  readyForReview,
  stallLimitMinutes,
} from "@/server/drafts/kyron-drafts/generation";
import { containsGenerateFlag } from "@/server/kyron-mcp/qa-tools";
import { failedParts } from "@/server/qa/kyron-lesson";
import { productionStateFor } from "@/server/production/service";
import type { DraftWorkspace, KyronBuildCheck } from "@/types/api";

const created = "2026-11-13T06:20:00.000Z";
const at = (minutes: number) => new Date(Date.parse(created) + minutes * 60_000);
const check: KyronBuildCheck = {
  checkedAt: at(20).toISOString(),
  collectionStatus: "started",
  lessonId: 24001,
  activityCount: 12,
  failed: [{ activityId: 506096, sectionId: 64094, name: "Derivative Count", parts: ["lecture_video"], failedScenes: 0 }],
};

describe("what failed in a Kyron activity", () => {
  it("names failed video parts and counts scenes that were not generated", () => {
    expect(
      failedParts({
        lecture_video: { video_status: "error", scenes: [{ scene_generation_status: "ok" }] },
        question_video: { video_status: "ok", scenes: [{ scene_generation_status: "error" }, { scene_preview_status: "failed" }] },
        wait_video: { video_status: null, scenes: [] },
      }),
    ).toEqual({ parts: ["lecture_video", "question_video"], failedScenes: 2 });
    expect(failedParts(null)).toEqual({ parts: [], failedScenes: 0 });
  });
});

describe("how a Kyron build is going", () => {
  const base = { check: null, createdAt: created, durationSeconds: 900, status: "started" as const, statusMessageChangedAt: null };

  it("waits 45 minutes for short lessons and 90 for long ones", () => {
    expect(stallLimitMinutes(480)).toBe(45);
    expect(stallLimitMinutes(900)).toBe(45);
    expect(stallLimitMinutes(1800)).toBe(90);
    expect(stallLimitMinutes(null)).toBe(45);
  });

  it("calls a build stuck only past its limit with no recent progress", () => {
    expect(draftGeneration(base, at(30))).toMatchObject({ stalled: false });
    expect(draftGeneration(base, at(50))).toMatchObject({ stalled: true, minutesSinceProgress: 50 });
    expect(draftGeneration({ ...base, statusMessageChangedAt: at(40).toISOString() }, at(50))).toMatchObject({
      stalled: false,
      minutesSinceProgress: 10,
    });
    expect(draftGeneration({ ...base, durationSeconds: 3600 }, at(50))).toMatchObject({ stalled: false });
  });

  it("reports a failed build with its check but never as stuck, and nothing once done", () => {
    expect(draftGeneration({ ...base, status: "error", check }, at(120))).toMatchObject({ stalled: false, check });
    expect(draftGeneration({ ...base, status: "done" }, at(120))).toBeUndefined();
  });

  it("validates a stored check and tells when the failures changed", () => {
    expect(parseBuildCheck(JSON.parse(JSON.stringify(check)))).toEqual(check);
    expect(parseBuildCheck({ failed: "nope" })).toBeNull();
    expect(failuresChanged(null, check)).toBe(true);
    expect(failuresChanged(check, { ...check, checkedAt: at(25).toISOString() })).toBe(false);
  });
});

describe("a build whose only failure is Kyron's own video render", () => {
  const done = { ...check, collectionStatus: "done" };

  it("goes on to QA and review when the template is complete", () => {
    expect(readyForReview(done)).toBe(true);
    expect(readyForReview({ ...done, failed: [] })).toBe(true);
    expect(videoOnlyFailure(done)).toBe(true);
  });

  it("does not while Kyron is building, when scenes are missing, or with no activities", () => {
    expect(readyForReview(check)).toBe(false);
    expect(readyForReview({ ...done, failed: [{ ...done.failed[0], failedScenes: 2 }] })).toBe(false);
    expect(readyForReview({ ...done, activityCount: 0, failed: [] })).toBe(false);
    expect(videoOnlyFailure({ ...done, failed: [] })).toBe(false);
    expect(videoOnlyFailure(null)).toBe(false);
  });
});

describe("the render flag guard on QA's Kyron writes", () => {
  it("finds generate_* flags anywhere in the arguments", () => {
    expect(containsGenerateFlag({ id: 1, lecture_video: { generate_video: true } })).toBe(true);
    expect(containsGenerateFlag({ lecture_video: { scenes: [{ id: 2, generate_scene_image: true }] } })).toBe(true);
    expect(containsGenerateFlag({ id: 1, lecture_video: { scenes: [{ id: 2, scene_narration: "generate_video" }] } })).toBe(
      false,
    );
  });
});

describe("the draft page's build report", () => {
  it("summarizes Kyron's long list of failed avatar videos", () => {
    const message = Array.from({ length: 15 }, (_, index) => `Could not generate avatar video for scene ${613880 + index}`).join(" ");

    expect(summarizeStatusMessage(message)).toBe("Kyron could not generate 15 avatar videos.");
    expect(summarizeStatusMessage("Task started.")).toBe("Task started.");
  });

  it("links an activity in Kyron Studio and describes what failed", () => {
    expect(studioActivityUrl("https://www.kyronlearning.com/studio/learning-assets/14853/overview", 64094, 506096)).toBe(
      "https://www.kyronlearning.com/studio/learning-assets/14853/sections/64094/activities/506096",
    );
    expect(describeFailure(check.failed[0])).toBe("lecture video failed");
    expect(describeFailure({ ...check.failed[0], parts: [], failedScenes: 1 })).toBe("1 scene not generated");
  });
});

describe("the production job for a failed Kyron build", () => {
  const workspace = { id: "ws-1", kyronDraftId: 14853 } as DraftWorkspace;
  const base = { budgetUsd: 1, costUsd: 0, lessonRun: null, setupRun: null, workspace };

  it("names the failed activities", () => {
    expect(productionStateFor({ ...base, draftStatus: "error", kyronFailedActivities: 4 })).toMatchObject({
      stage: "blocked",
      needs: ["Kyron shows errors in 4 activities; open them from the draft page"],
    });
    expect(productionStateFor({ ...base, draftStatus: "started", kyronFailedActivities: 1 })).toMatchObject({
      stage: "generating",
      stageMessage: "Kyron is generating the lesson. Kyron shows errors in 1 activity.",
    });
    expect(productionStateFor({ ...base, draftStatus: "error" })).toMatchObject({
      needs: ["Check the draft in Kyron Studio"],
    });
  });
});
