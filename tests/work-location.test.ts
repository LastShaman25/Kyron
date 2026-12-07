import { describe, expect, it } from "vitest";

import {
  draftWorkLocation,
  LESSON_CHECK_WAITING_MESSAGE,
  productionJobLocation,
  productionStageStartedAt,
  qaRunLocation,
  qaStepLocation,
  WORK_PLACE_LABELS,
} from "@/lib/work-location";
import type { ProductionJob, ProductionStage, QaRunStage, QaStepKind } from "@/types/api";

const STEP_KINDS: QaStepKind[] = [
  "snapshot",
  "check",
  "decide",
  "revise",
  "verify",
  "recheck",
  "video_request",
  "video_poll",
  "media_check",
  "finalize",
  "pictures",
];

const kyronLesson = { source: "kyron_mcp", target: "lesson" } as const;
const setupRun = { source: "workspace_setup", target: "course_setup" } as const;
const pastedLesson = { source: "manual", target: "lesson" } as const;

describe("where QA work happens", () => {
  it("is Kyron only while Kyron renders; Course Studio does every other step", () => {
    for (const kind of STEP_KINDS) {
      expect(qaStepLocation(kind, kyronLesson).place, kind).toBe(kind === "video_poll" ? "kyron" : "studio");
      expect(qaStepLocation(kind, setupRun).note, kind).toBeTruthy();
    }
  });

  it("says when Course Studio is reading from or writing to Kyron", () => {
    expect(qaStepLocation("snapshot", kyronLesson).note).toBe("reading the course from Kyron");
    expect(qaStepLocation("revise", kyronLesson).note).toBe("saving fixes in Kyron");
    expect(qaStepLocation("video_request", kyronLesson).note).toBe("asking Kyron to render the videos");
    expect(qaStepLocation("media_check", kyronLesson).note).toBe("checking the narration with Kyron's captions");
  });

  it("names what a setup check or a pasted lesson works on, without Kyron", () => {
    expect(qaStepLocation("snapshot", setupRun)).toEqual({ place: "studio", note: "reading the course setup" });
    expect(qaStepLocation("revise", setupRun)).toEqual({ place: "studio", note: "fixing the course setup" });
    expect(qaStepLocation("snapshot", pastedLesson).note).toBe("reading the lesson");
    expect(qaStepLocation("revise", pastedLesson).note).toBe("fixing the lesson");
    expect(qaStepLocation("media_check", pastedLesson).note).toBe("checking the video's narration");
  });

  it("names an uploaded video's check as such, even on a Kyron lesson", () => {
    expect(qaStepLocation("media_check", { ...kyronLesson, media: { source: "upload" } }).note).toBe(
      "checking the uploaded video's narration",
    );
    expect(qaStepLocation("media_check", { ...kyronLesson, media: { source: "kyron_mcp" } }).note).toBe(
      "checking the narration with Kyron's captions",
    );
  });

  it("places a whole run: its step while busy, the person while waiting, nothing when done", () => {
    expect(qaRunLocation({ ...kyronLesson, stage: "video", currentStep: "video_poll" })?.place).toBe("kyron");
    expect(qaRunLocation({ ...kyronLesson, stage: "checking", currentStep: "check" })?.place).toBe("studio");
    expect(qaRunLocation({ ...kyronLesson, stage: "queued", currentStep: null })).toEqual({
      place: "studio",
      note: "waiting to start",
    });

    for (const stage of ["awaiting_approval", "escalated", "changes_proposed"] satisfies QaRunStage[]) {
      expect(qaRunLocation({ ...setupRun, stage })?.place, stage).toBe("person");
    }

    expect(qaRunLocation({ ...kyronLesson, stage: "awaiting_approval" })?.place).toBe("person");
    // On a generated Kyron lesson, escalated findings are what QA could not fix: nobody decides them.
    expect(qaRunLocation({ ...kyronLesson, stage: "escalated" })).toBeNull();

    for (const stage of ["passed", "verified", "incomplete", "blocked", "error"] satisfies QaRunStage[]) {
      expect(qaRunLocation({ ...kyronLesson, stage, currentStep: null }), stage).toBeNull();
    }
  });
});

describe("where the draft steps happen", () => {
  it("drafts, checks and sends the plan in Course Studio, and builds in Kyron", () => {
    expect(draftWorkLocation("drafting_plan").place).toBe("studio");
    expect(draftWorkLocation("checking_plan")).toEqual({ place: "studio", note: "checking the plan" });
    expect(draftWorkLocation("submitting")).toEqual({
      place: "studio",
      note: "checking the plan, then sending it to Kyron",
    });
    expect(draftWorkLocation("building")).toEqual({ place: "kyron", note: "building the course" });
    expect(draftWorkLocation("starting_qa").place).toBe("studio");
  });

  it("names each place", () => {
    expect(WORK_PLACE_LABELS).toEqual({ kyron: "In Kyron", studio: "In Course Studio", person: "Your turn" });
  });
});

describe("where a Production row stands", () => {
  const job = (stage: ProductionStage, needs: string[] = [], stageMessage = "Working.") => ({ stage, needs, stageMessage });

  it("is the person's turn whenever something is needed from them", () => {
    expect(productionJobLocation(job("setup", ["Create the Kyron draft"]))).toEqual({
      place: "person",
      note: "create the Kyron draft",
    });
    expect(productionJobLocation(job("approval", ["Check the content and scenes, then approve to render video"]))?.place).toBe(
      "person",
    );
    expect(productionJobLocation(job("review", ["Decide 2 escalated finding(s)"]))?.place).toBe("person");
    // An acronym stays as written.
    expect(productionJobLocation(job("blocked", ["QA_COURSE_BUDGET_USD is too low"]))?.note).toBe(
      "QA_COURSE_BUDGET_USD is too low",
    );
  });

  it("says who works when nobody is needed", () => {
    expect(productionJobLocation(job("setup"))).toEqual({ place: "studio", note: "checking the course setup" });
    expect(productionJobLocation(job("generating", [], "Kyron is generating the lesson."))).toEqual({
      place: "kyron",
      note: "building the course",
    });
    expect(productionJobLocation(job("generating", [], LESSON_CHECK_WAITING_MESSAGE))).toEqual({
      place: "studio",
      note: "starting the quality check",
    });
    expect(productionJobLocation(job("lesson_qa"))?.place).toBe("studio");
    expect(productionJobLocation(job("video"))?.place).toBe("kyron");
    expect(productionJobLocation(job("blocked"))?.place).toBe("person");
  });

  it("has no marker once done, or when QA could not fix everything with nobody to decide", () => {
    expect(productionJobLocation(job("ready", ["Publish in Kyron when approved (never automatic)"]))).toBeNull();
    expect(productionJobLocation(job("review"))).toBeNull();
  });

  it("names the running step during a render: only the render itself is in Kyron", () => {
    const step = (kind: QaStepKind, mediaSource: "upload" | "kyron_mcp" | null = null) => ({
      ...job("video"),
      currentStep: { kind, source: "kyron_mcp", target: "lesson", mediaSource } as const,
    });

    expect(productionJobLocation(step("video_request"))).toEqual({
      place: "studio",
      note: "asking Kyron to render the videos",
    });
    expect(productionJobLocation(step("video_poll"))).toEqual({ place: "kyron", note: "rendering the videos" });
    expect(productionJobLocation(step("media_check", "kyron_mcp"))?.note).toBe("checking the narration with Kyron's captions");
    expect(productionJobLocation(step("media_check", "upload"))?.note).toBe("checking the uploaded video's narration");
    // A job saved before steps were recorded still shows the render.
    expect(productionJobLocation(job("video"))?.place).toBe("kyron");
  });

  it("times the stage from when it began in its current place, not from the latest message", () => {
    const base = { needs: [], stageMessage: "Running…" };
    const qaEvents: ProductionJob["events"] = [
      { at: "2026-12-07T10:00:00.000Z", stage: "generating", message: "Kyron is generating the lesson.", place: "kyron" },
      { at: "2026-12-07T10:12:00.000Z", stage: "lesson_qa", message: "Running alignment checks…", place: "studio" },
      { at: "2026-12-07T10:13:00.000Z", stage: "lesson_qa", message: "Reviewing findings…", place: "studio" },
    ];

    expect(
      productionStageStartedAt({ ...base, events: qaEvents, stage: "lesson_qa", updatedAt: "2026-12-07T10:13:00.000Z" }),
    ).toBe("2026-12-07T10:12:00.000Z");

    // Kyron's build hands over to QA inside the same stage: the clock restarts.
    const handover: ProductionJob["events"] = [
      { at: "2026-12-07T10:10:00.000Z", stage: "generating", message: "Kyron is generating the lesson.", place: "kyron" },
      { at: "2026-12-07T10:40:00.000Z", stage: "generating", message: LESSON_CHECK_WAITING_MESSAGE, place: "studio" },
    ];

    expect(
      productionStageStartedAt({
        events: handover,
        needs: [],
        stage: "generating",
        stageMessage: LESSON_CHECK_WAITING_MESSAGE,
        updatedAt: "2026-12-07T10:40:00.000Z",
      }),
    ).toBe("2026-12-07T10:40:00.000Z");

    // Events saved before places were recorded count as the same place.
    const legacy: ProductionJob["events"] = [
      { at: "2026-12-07T09:00:00.000Z", stage: "setup", message: "Production job created." },
      { at: "2026-12-07T09:05:00.000Z", stage: "setup", message: "Checking and fixing the course setup." },
    ];

    expect(productionStageStartedAt({ ...base, events: legacy, stage: "setup", updatedAt: "2026-12-07T09:05:00.000Z" })).toBe(
      "2026-12-07T09:00:00.000Z",
    );
    // No event in the current stage yet: fall back to the last update.
    expect(
      productionStageStartedAt({ ...base, events: qaEvents, stage: "approval", updatedAt: "2026-12-07T10:20:00.000Z" }),
    ).toBe("2026-12-07T10:20:00.000Z");
    expect(productionStageStartedAt({ ...base, events: [], stage: "setup", updatedAt: "2026-12-07T09:00:00.000Z" })).toBe(
      "2026-12-07T09:00:00.000Z",
    );
  });
});
