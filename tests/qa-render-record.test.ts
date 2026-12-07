import { describe, expect, it } from "vitest";

import { formatDateTime } from "@/features/qa/labels";
import { approvalRows, renderStatus, supportReportText, videoFormatSummary } from "@/features/qa/render-record";
import type { QaMediaCheck, QaRenderApproval, QaRun, QaRunDetailResponse, QaVideoFormatResult } from "@/types/api";

const pending: QaRenderApproval = {
  status: "pending",
  requestedAt: "2026-11-13T10:00:00.000Z",
  snapshotId: "snap",
  decidedBy: null,
  decidedAt: null,
  rendersAllowed: 2,
};
const approved: QaRenderApproval = { ...pending, status: "approved", decidedBy: "CPE Admin", decidedAt: "2026-11-13T11:00:00.000Z", renderingOff: false };

function format(status: QaVideoFormatResult["status"], message: string | null = null): QaVideoFormatResult {
  return { format: "stevens", status, message, at: "2026-11-13T09:00:00.000Z" };
}

function media(status: QaMediaCheck["status"], message: string | null = null): QaMediaCheck {
  return { fileName: "Kyron render", byteSize: 0, source: "kyron_mcp", status, transcript: null, message };
}

function run(overrides: Partial<QaRun> = {}): QaRun {
  return {
    id: "run-1",
    stage: "awaiting_approval",
    stageMessage: "Waiting for approval.",
    media: null,
    renderApproval: null,
    videoFormat: null,
    videoRequests: 0,
    ...overrides,
  } as QaRun;
}

describe("video format on the QA record", () => {
  it("says nothing was applied for runs without a format", () => {
    expect(videoFormatSummary(run())).toBeNull();
  });

  it("names the format and its pages when it is in the course", () => {
    expect(videoFormatSummary(run({ videoFormat: format("applied") }))).toMatchObject({
      tone: "success",
      canRetry: false,
      text: expect.stringContaining("Stevens video format applied: the template's background page is behind every scene"),
    });
    expect(videoFormatSummary(run({ videoFormat: format("already_applied") }))?.text).toContain("already in the course");
    // A check that kept what it did says where each page is.
    expect(
      videoFormatSummary(run({ videoFormat: format("applied", 'background page behind every scene; opening page added at the start of "Modeling Measurements"') }))
        ?.text,
    ).toBe('Stevens video format applied: background page behind every scene; opening page added at the start of "Modeling Measurements".');
  });

  it("warns when the format is only partly in the course, without a retry that cannot help", () => {
    const message =
      "background page behind every scene; no opening page: the course has no activity with a lecture video to hold it; no closing page: the course has no activity with a lecture video to hold it";

    expect(videoFormatSummary(run({ videoFormat: format("incomplete", message), renderApproval: pending }))).toEqual({
      tone: "warning",
      canRetry: false,
      text: `The Stevens video format is only partly in the course: ${message}.`,
    });
  });

  it("explains a skipped format without offering a retry", () => {
    expect(videoFormatSummary(run({ videoFormat: format("skipped", "The course was already rendered.") }))).toEqual({
      tone: "warning",
      canRetry: false,
      text: "This check did not change the Stevens video format. The course was already rendered.",
    });
  });

  it("offers running QA again for a failed format only until the course is approved", () => {
    const failed = format("failed", "The opening page could not be added.");

    expect(videoFormatSummary(run({ videoFormat: failed, renderApproval: pending }))).toEqual({
      tone: "warning",
      canRetry: true,
      text: "The Stevens video format could not be fully applied: The opening page could not be added.",
    });
    expect(videoFormatSummary(run({ videoFormat: failed, renderApproval: approved }))?.canRetry).toBe(false);
  });
});

describe("approval on the QA record", () => {
  it("has no rows before QA asks for an approval", () => {
    expect(approvalRows(run())).toEqual([]);
  });

  it("shows a pending approval and the renders it covers", () => {
    expect(approvalRows(run({ renderApproval: pending }))).toEqual([
      { label: "Requested", value: formatDateTime(pending.requestedAt) },
      { label: "Decision", value: "Waiting for the course owner's approval on Check content & scenes" },
      { label: "Renders", value: "0 of 2 used" },
    ]);
  });

  it("shows who approved, the renders used, and that rendering was off", () => {
    expect(approvalRows(run({ renderApproval: approved, videoRequests: 1 }))).toEqual([
      { label: "Requested", value: formatDateTime(pending.requestedAt) },
      { label: "Decision", value: `Approved by CPE Admin, ${formatDateTime(approved.decidedAt)}` },
      { label: "Renders", value: "1 of 2 used" },
    ]);
    expect(approvalRows(run({ renderApproval: { ...approved, renderingOff: true } })).at(-1)).toEqual({
      label: "Rendering",
      value: "Off when it was approved, so nothing was rendered",
    });
  });
});

describe("render status on the QA record", () => {
  it("never claims a render before approval", () => {
    expect(renderStatus(run({ renderApproval: pending }))).toMatchObject({
      tone: "info",
      label: "Not rendered: nothing renders before the course is approved.",
      supportReport: false,
    });
  });

  it("says an approval given while rendering was off rendered nothing", () => {
    expect(renderStatus(run({ renderApproval: { ...approved, renderingOff: true } }))).toMatchObject({
      tone: "warning",
      label: "Not rendered: video rendering was off when the course was approved.",
    });
  });

  it("shows a render in progress, checked, or failed with Kyron's message and the support report", () => {
    expect(renderStatus(run({ renderApproval: approved, videoRequests: 1, stage: "video", stageMessage: "Kyron is rendering." }))).toMatchObject({
      tone: "info",
      label: "Kyron is rendering the videos.",
    });
    expect(renderStatus(run({ renderApproval: approved, videoRequests: 1, media: media("checked") }))).toMatchObject({
      tone: "success",
      supportReport: false,
    });
    expect(renderStatus(run({ renderApproval: approved, videoRequests: 1, media: media("failed", "Kyron reported 1 failed video part.") }))).toEqual({
      tone: "error",
      label: "The render or its narration check failed.",
      message: "Kyron reported 1 failed video part.",
      supportReport: true,
    });
  });

  it("shows a run that stopped after approval as unfinished", () => {
    expect(renderStatus(run({ renderApproval: approved, videoRequests: 1, stage: "blocked", stageMessage: "The run reached its token budget." }))).toEqual({
      tone: "error",
      label: "The render did not finish.",
      message: "The run reached its token budget.",
      supportReport: false,
    });
  });

  it("builds the Kyron support report from what the app recorded", () => {
    const detail = {
      lesson: { kyronLessonId: 14853 },
      run: run({ renderApproval: approved, media: media("failed", "Kyron reported 1 failed video part.") }),
    } as Pick<QaRunDetailResponse, "lesson" | "run">;

    expect(supportReportText(detail)).toBe(
      [
        "Kyron draft 14853: the lesson videos failed to render.",
        "What the app saw: Kyron reported 1 failed video part.",
        `Render approved ${formatDateTime(approved.decidedAt)}; QA run run-1.`,
      ].join("\n"),
    );
    expect(supportReportText(detail)).not.toMatch(/https?:/);
  });
});
