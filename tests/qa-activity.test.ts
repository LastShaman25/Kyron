import { describe, expect, it } from "vitest";

import { stampActivity } from "@/server/qa/activity";
import type { StoredQaRun } from "@/server/qa/types";

const T0 = "2026-12-07T10:00:00.000Z";
const T1 = "2026-12-07T10:01:00.000Z";
const T2 = "2026-12-07T10:02:00.000Z";

// Only the fields stampActivity reads; the rest of a run doesn't matter here.
function run(fields: Partial<StoredQaRun>): StoredQaRun {
  return {
    stage: "checking",
    stageMessage: "Running alignment checks…",
    pendingSteps: [],
    createdAt: T0,
    updatedAt: T0,
    ...fields,
  } as StoredQaRun;
}

const poll = { kind: "video_poll", attempt: 1 } as const;
const check = { kind: "check", evaluator: "alignment", activityIds: null } as unknown as StoredQaRun["pendingSteps"][number];

describe("when the current step and the busy spell began", () => {
  it("stamps a new run at its creation", () => {
    const fresh = stampActivity(null, run({ pendingSteps: [check] }), T0);

    expect(fresh.stageSince).toBe(T0);
    expect(fresh.busySince).toBe(T0);
    expect(stampActivity(null, run({}), T0).busySince).toBeNull();
  });

  it("restarts the step clock when the message changes, and keeps it when it doesn't", () => {
    const before = run({ pendingSteps: [check], stageSince: T0, busySince: T0 });
    const nextStep = stampActivity(before, run({ pendingSteps: [check], stageMessage: "Running assessment checks…" }), T1);

    expect(nextStep.stageSince).toBe(T1);
    expect(nextStep.busySince).toBe(T0);

    // A render check re-queues the same message: the render's clock keeps going.
    const rendering = run({ stage: "video", stageMessage: "Waiting for video generation…", pendingSteps: [poll], stageSince: T1, busySince: T0 });
    const checkedAgain = stampActivity(rendering, { ...rendering, updatedAt: T2 }, T2);

    expect(checkedAgain.stageSince).toBe(T1);
    expect(checkedAgain.busySince).toBe(T0);
  });

  it("starts a busy spell when work is queued, and clears it when the run goes idle", () => {
    const waiting = run({ stage: "awaiting_approval", stageMessage: "Waiting for approval.", stageSince: T0, busySince: null });
    const approved = stampActivity(waiting, run({ stage: "video", stageMessage: "Requesting video generation…", pendingSteps: [poll] }), T1);

    expect(approved.busySince).toBe(T1);
    expect(approved.stageSince).toBe(T1);

    const finished = stampActivity(approved, run({ stage: "passed", stageMessage: "Passed.", pendingSteps: [] }), T2);

    expect(finished.busySince).toBeNull();
    expect(finished.stageSince).toBe(T2);
  });

  it("starts a new step clock when work is queued on an idle run, even with the same message", () => {
    const settled = run({ stage: "escalated", stageMessage: "Findings need a decision.", stageSince: T0, busySince: null });
    const decided = stampActivity(settled, { ...settled, pendingSteps: [check] }, T1);

    expect(decided.stageSince).toBe(T1);
    expect(decided.busySince).toBe(T1);
  });

  it("gives a run saved before these fields sensible times", () => {
    const legacy = run({ pendingSteps: [poll], stage: "video", stageMessage: "Waiting for video generation…", updatedAt: T1 });
    const stamped = stampActivity(legacy, { ...legacy, updatedAt: T2 }, T2);

    expect(stamped.stageSince).toBe(T1);
    expect(stamped.busySince).toBe(T1);
  });
});
