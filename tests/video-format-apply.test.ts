import { beforeEach, describe, expect, it, vi } from "vitest";

import type { KyronFormatOutcome } from "@/server/qa/kyron-lesson";

const mocks = vi.hoisted(() => ({
  runs: [] as Array<Record<string, unknown>>,
  writable: true,
  writeBlockedBy: null as string | null,
  applyError: null as Error | null,
  applied: [] as Array<{ draftId: number; setup: Record<string, unknown>; options: Record<string, unknown> | undefined }>,
  outcome: null as unknown,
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
  applyKyronVideoFormat: async (draftId: number, setup: Record<string, unknown>, options?: Record<string, unknown>) => {
    if (mocks.applyError) {
      throw mocks.applyError;
    }

    mocks.applied.push({ draftId, setup, options });

    return mocks.outcome;
  },
}));
vi.mock("@/server/video-formats/cards", () => ({
  readFormatPage: async () => Buffer.from("page"),
  renderFormatCard: async () => Buffer.from("card"),
}));

import { applyVideoFormatForLesson, describeFormatResult, formatStatus } from "@/server/video-formats/apply";
import { renderNotes, repairFormatPagesForRender } from "@/server/video-formats/setup";
import type { QaLesson } from "@/types/api";

const lesson = { id: "lesson-1", workspaceId: "ws-1", ownerId: "owner-1", kyronLessonId: 14853 } as QaLesson;
const FRESH: KyronFormatOutcome = {
  theme: "applied",
  settings: ["background", "texture", "logo"],
  scenesMoved: 0,
  opening: { status: "added", activityName: "Introduction", fallback: false },
  closing: { status: "added", activityName: "Conclusion", fallback: false },
};

beforeEach(() => {
  mocks.runs = [];
  mocks.writable = true;
  mocks.writeBlockedBy = null;
  mocks.applyError = null;
  mocks.applied = [];
  mocks.outcome = FRESH;
});

describe("applying the draft's video format before QA", () => {
  it("applies the chosen format with its colors and pages, drawing the pages only when asked", async () => {
    await expect(applyVideoFormatForLesson(lesson)).resolves.toMatchObject({
      format: "stevens",
      status: "applied",
      message:
        `background page added behind every scene; Kyron's doodle background texture turned off; template logo set as the lesson's logo, in place of the organization's; opening page added at the start of "Introduction"; closing page added at the end of "Conclusion"`,
    });
    expect(mocks.applied).toHaveLength(1);
    expect(mocks.applied[0]).toMatchObject({
      draftId: 14853,
      setup: { primaryColor: "#A32537", openingNarration: "Welcome to Intro to PDEs." },
      options: { mayChangeTheme: true, mayAddPages: true },
    });
    await expect((mocks.applied[0].setup.opening as () => Promise<Buffer>)()).resolves.toEqual(Buffer.from("card"));
  });

  it("once any earlier check rendered, keeps the background but still adds and repairs the pages", async () => {
    mocks.runs = [{ videoRequests: 0, renderApproval: null }, { videoRequests: 1, renderApproval: { status: "approved" } }];
    mocks.outcome = {
      theme: "ok",
      settings: [],
      scenesMoved: 0,
      opening: { status: "added", activityName: "Modeling Measurements", fallback: true },
      closing: { status: "repaired", activityName: "Model Symbols Matter", fallback: true },
    };

    await expect(applyVideoFormatForLesson(lesson)).resolves.toMatchObject({
      status: "applied",
      message:
        'background page behind every scene; opening page added at the start of "Modeling Measurements" (this course has no Introduction); closing page in "Model Symbols Matter" repaired (Full Image layout, with its picture)',
    });
    expect(mocks.applied[0].options).toEqual({ mayChangeTheme: false, mayAddPages: true });

    // A course rendered before it had the template's background keeps its look.
    mocks.outcome = {
      theme: "not_applied",
      settings: [],
      scenesMoved: 0,
      opening: { status: "missing", activityName: null, fallback: false },
      closing: { status: "missing", activityName: null, fallback: false },
    };
    await expect(applyVideoFormatForLesson(lesson)).resolves.toMatchObject({
      status: "skipped",
      message: expect.stringContaining("re-render every video"),
    });
  });

  it("still changes the background after an approval made while rendering was off", async () => {
    mocks.runs = [{ videoRequests: 0, renderApproval: { status: "approved", renderingOff: true } }];

    await expect(applyVideoFormatForLesson(lesson)).resolves.toMatchObject({ status: "applied" });
    expect(mocks.applied[0].options).toMatchObject({ mayChangeTheme: true });
  });

  it("says when a page has no place, and when everything was already there", async () => {
    mocks.outcome = { ...FRESH, theme: "ok", opening: { status: "no_place", activityName: null, fallback: false } };
    await expect(applyVideoFormatForLesson(lesson)).resolves.toMatchObject({
      status: "incomplete",
      message: expect.stringContaining("no opening page: the course has no activity with a lecture video to hold it"),
    });

    mocks.outcome = {
      theme: "ok",
      settings: [],
      scenesMoved: 0,
      opening: { status: "ok", activityName: "Introduction", fallback: false },
      closing: { status: "ok", activityName: "Conclusion", fallback: false },
    };
    await expect(applyVideoFormatForLesson(lesson)).resolves.toMatchObject({
      status: "already_applied",
      message: 'background page behind every scene; opening page in "Introduction"; closing page in "Conclusion"',
    });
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

    // With no Kyron connection at all, the admin connects it; no permission is blamed.
    mocks.writeBlockedBy = "kyron_not_connected";
    await expect(applyVideoFormatForLesson(lesson)).resolves.toMatchObject({
      status: "skipped",
      message: "Kyron is not connected, so the format was not applied. The admin connects Kyron on the Kyron page.",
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

  it("words each result for the run's events", () => {
    const at = "2026-12-07T00:00:00.000Z";
    const [status, message] = formatStatus(FRESH);

    expect(describeFormatResult({ format: "cpe", status, message, at })).toEqual({
      level: "info",
      message: `Applied the CPE video format: ${message}.`,
    });
    expect(describeFormatResult({ format: "cpe", status: "incomplete", message: "no opening page", at })).toEqual({
      level: "warn",
      message: "The CPE video format is only partly in the course: no opening page.",
    });
  });

  it("says which template settings and scenes it changed", () => {
    const pagesInPlace = {
      opening: { status: "ok" as const, activityName: "Introduction", fallback: false },
      closing: { status: "ok" as const, activityName: "Conclusion", fallback: false },
    };

    // A new course: the background is part of the theme, so it is not told twice.
    expect(formatStatus(FRESH)).toEqual([
      "applied",
      "background page added behind every scene; Kyron's doodle background texture turned off; template logo set as the lesson's logo, in place of the organization's; opening page added at the start of \"Introduction\"; closing page added at the end of \"Conclusion\"",
    ]);
    // A course themed before the logo moved to Kyron's corner.
    expect(formatStatus({ theme: "ok", settings: ["background", "texture", "logo"], scenesMoved: 14, ...pagesInPlace })).toEqual([
      "applied",
      "background page behind every scene; background page sent to Kyron again; Kyron's doodle background texture turned off; template logo set as the lesson's logo, in place of the organization's; 14 full-image scenes moved to Image Left, so the template shows behind them; opening page in \"Introduction\"; closing page in \"Conclusion\"",
    ]);
    expect(formatStatus({ theme: "ok", settings: [], scenesMoved: 1, ...pagesInPlace })[1]).toContain(
      "1 full-image scene moved to Image Left, so the template shows behind it",
    );
    // Everything already in place.
    expect(formatStatus({ theme: "ok", settings: [], scenesMoved: 0, ...pagesInPlace })[0]).toBe("already_applied");
  });
});

describe("repairing the template's pages just before a render", () => {
  it("only repairs: never the theme, never a new page", async () => {
    mocks.outcome = {
      theme: "ok",
      settings: [],
      scenesMoved: 0,
      opening: { status: "missing", activityName: "Modeling Measurements", fallback: true },
      closing: { status: "repaired", activityName: "Model Symbols Matter", fallback: true },
    };

    await expect(repairFormatPagesForRender(lesson)).resolves.toEqual([
      {
        level: "warn",
        message:
          'The template\'s opening page is not in the course (it belongs in "Modeling Measurements"). The course was approved without it, so the render goes ahead; run QA again before the next render to add it.',
      },
      {
        level: "info",
        message: 'Before rendering, QA repaired the template\'s closing page in "Model Symbols Matter" (Full Image layout, with its picture).',
      },
    ]);
    expect(mocks.applied[0].options).toEqual({ mayChangeTheme: false, mayAddPages: false });
  });

  it("lets a Kyron problem through, so the render step tries again", async () => {
    mocks.applyError = new Error("Kyron is busy");

    await expect(repairFormatPagesForRender(lesson)).rejects.toThrow("Kyron is busy");
  });

  it("says nothing for a course without the template, or with its pages in place", () => {
    expect(
      renderNotes({
        theme: "not_applied",
        settings: [],
        scenesMoved: 0,
        opening: { status: "missing", activityName: null, fallback: false },
        closing: { status: "missing", activityName: null, fallback: false },
      }),
    ).toEqual([]);
    expect(
      renderNotes({
        theme: "ok",
        settings: [],
        scenesMoved: 0,
        opening: { status: "ok", activityName: "Introduction", fallback: false },
        closing: { status: "ok", activityName: "Conclusion", fallback: false },
      }),
    ).toEqual([]);
  });
});
