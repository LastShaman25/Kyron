import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  runs: [] as Array<Record<string, unknown>>,
  writable: true,
  writeBlockedBy: null as string | null,
  applyError: null as Error | null,
  applied: [] as Array<{ draftId: number; setup: Record<string, unknown> }>,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/server/drafts/workspaces/repository", () => ({
  getDraftWorkspaceById: async () => ({ id: "ws-1", name: "Intro to PDEs", videoFormat: "stevens" }),
}));
vi.mock("@/server/qa/repository", () => ({ listRuns: async () => mocks.runs }));
vi.mock("@/server/qa/content-sources", () => ({
  resolveContentSource: async () => ({ writable: mocks.writable, writeBlockedBy: mocks.writeBlockedBy }),
}));
vi.mock("@/server/qa/kyron-lesson", () => ({
  applyKyronVideoFormat: async (draftId: number, setup: Record<string, unknown>) => {
    if (mocks.applyError) {
      throw mocks.applyError;
    }

    mocks.applied.push({ draftId, setup });

    return "applied";
  },
}));
vi.mock("@/server/video-formats/cards", () => ({
  readFormatPage: async () => Buffer.from("page"),
  renderFormatCard: async () => Buffer.from("card"),
}));

import { applyVideoFormatForLesson } from "@/server/video-formats/apply";
import type { QaLesson } from "@/types/api";

const lesson = { id: "lesson-1", workspaceId: "ws-1", ownerId: "owner-1", kyronLessonId: 14853 } as QaLesson;

beforeEach(() => {
  mocks.runs = [];
  mocks.writable = true;
  mocks.writeBlockedBy = null;
  mocks.applyError = null;
  mocks.applied = [];
});

describe("applying the draft's video format before QA", () => {
  it("applies the chosen format with its colors and pages", async () => {
    await expect(applyVideoFormatForLesson(lesson)).resolves.toMatchObject({ format: "stevens", status: "applied" });
    expect(mocks.applied).toHaveLength(1);
    expect(mocks.applied[0]).toMatchObject({
      draftId: 14853,
      setup: { primaryColor: "#A32537", openingNarration: "Welcome to Intro to PDEs." },
    });
  });

  it("leaves the format alone once any earlier check rendered, even if later checks did not", async () => {
    mocks.runs = [{ videoRequests: 0, renderApproval: null }, { videoRequests: 1, renderApproval: { status: "approved" } }];

    await expect(applyVideoFormatForLesson(lesson)).resolves.toMatchObject({ status: "skipped" });
    expect(mocks.applied).toEqual([]);
  });

  it("still applies after an approval made while rendering was off", async () => {
    mocks.runs = [{ videoRequests: 0, renderApproval: { status: "approved", renderingOff: true } }];

    await expect(applyVideoFormatForLesson(lesson)).resolves.toMatchObject({ status: "applied" });
  });

  it("skips when QA may not change the draft, and reports a failure without throwing", async () => {
    mocks.writable = false;
    mocks.writeBlockedBy = "QA_KYRON_WRITES";
    await expect(applyVideoFormatForLesson(lesson)).resolves.toMatchObject({
      status: "skipped",
      message: "QA may not change this Kyron draft (QA_KYRON_WRITES), so the format was not applied.",
    });

    // Without write permission the admin reconnects Kyron; no switch is named.
    mocks.writeBlockedBy = "kyron_access";
    await expect(applyVideoFormatForLesson(lesson)).resolves.toMatchObject({
      status: "skipped",
      message:
        "The Kyron connection has no write permission, so the format was not applied. The admin can reconnect Kyron on the Kyron page.",
    });

    mocks.writable = true;
    mocks.applyError = new Error("Kyron did not accept the opening-page.png upload (HTTP 503).");
    await expect(applyVideoFormatForLesson(lesson)).resolves.toMatchObject({
      status: "failed",
      message: expect.stringContaining("HTTP 503"),
    });
  });

  it("does nothing for a check that is not of a generated Kyron draft", async () => {
    await expect(applyVideoFormatForLesson({ ...lesson, kyronLessonId: null })).resolves.toBeNull();
  });
});
