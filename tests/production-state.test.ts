import { describe, expect, it, vi } from "vitest";

const spend = vi.hoisted(() => ({ budgetUsd: null as number | null, costUsd: 0 }));

vi.mock("server-only", () => ({}));
vi.mock("@/server/production/repository", () => ({
  getJobByWorkspace: async () => (spend.budgetUsd === null ? null : { budgetUsd: spend.budgetUsd }),
  getWorkspaceCostUsd: async () => spend.costUsd,
}));
vi.mock("@/server/qa/repository", () => ({}));
vi.mock("@/server/drafts/workspaces/repository", () => ({}));
vi.mock("@/server/logging/writer", () => ({ logEvent: vi.fn() }));

import { courseBudgetShareUsed, productionStateFor } from "@/server/production/service";
import type { StoredQaRun } from "@/server/qa/types";
import type { DraftWorkspace } from "@/types/api";

const workspace = (kyronDraftId: number | null) => ({ id: "ws-1", name: "Course", kyronDraftId }) as DraftWorkspace;
const run = (overrides: Partial<StoredQaRun>) =>
  ({ stage: "passed", stageMessage: "Done.", pendingSteps: [], findings: [], humanChecks: [], media: null, ...overrides }) as StoredQaRun;
const base = { budgetUsd: 1, costUsd: 0.01, draftStatus: null, lessonRun: null, setupRun: null };

describe("production stage", () => {
  it("records the running QA step, so the row can say where the work is", () => {
    const rendering = run({
      source: "kyron_mcp",
      target: "lesson",
      stage: "video",
      stageMessage: "Waiting for video generation…",
      pendingSteps: [{ kind: "video_poll", attempt: 3 }],
    });

    expect(productionStateFor({ ...base, workspace: workspace(14826), draftStatus: "done", lessonRun: rendering })).toMatchObject({
      stage: "video",
      currentStep: { kind: "video_poll", source: "kyron_mcp", target: "lesson", mediaSource: null },
    });
    expect(
      productionStateFor({
        ...base,
        workspace: workspace(null),
        setupRun: run({ source: "workspace_setup", target: "course_setup", pendingSteps: [{ kind: "revise" }] }),
      }).currentStep,
    ).toMatchObject({ kind: "revise", target: "course_setup" });
    // Nothing is running once the check has settled.
    expect(productionStateFor({ ...base, workspace: workspace(null), setupRun: run({}) }).currentStep).toBeNull();
  });

  it("follows a course from setup to review", () => {
    expect(productionStateFor({ ...base, workspace: workspace(null) })).toMatchObject({
      stage: "setup",
      needs: ["Generate the course setup"],
    });
    expect(productionStateFor({ ...base, workspace: workspace(null), setupRun: run({}) })).toMatchObject({
      stage: "setup",
      needs: ["Create the Kyron draft"],
    });
    expect(productionStateFor({ ...base, workspace: workspace(14826), draftStatus: "started" }).stage).toBe("generating");
    expect(
      productionStateFor({
        ...base,
        workspace: workspace(14826),
        draftStatus: "done",
        lessonRun: run({ stage: "checking", stageMessage: "Running fidelity checks…", pendingSteps: [{ kind: "decide" }] }),
      }),
    ).toMatchObject({ stage: "lesson_qa", needs: [] });
    expect(
      productionStateFor({
        ...base,
        workspace: workspace(14826),
        draftStatus: "done",
        lessonRun: run({ stage: "video", pendingSteps: [{ kind: "video_poll", attempt: 3 }] }),
      }).stage,
    ).toBe("video");
    expect(
      productionStateFor({
        ...base,
        workspace: workspace(14826),
        draftStatus: "done",
        lessonRun: run({ humanChecks: [{ criterionId: "tutor", title: "Tutor", status: "pending", note: null, decidedBy: null, decidedAt: null }] }),
      }),
    ).toMatchObject({ stage: "review", needs: ["Render and check the video", "Complete 1 human check(s)"] });
    expect(
      productionStateFor({ ...base, workspace: workspace(14826), draftStatus: "done", lessonRun: run({ stage: "verified" }) }).stage,
    ).toBe("ready");
  });

  it("blocks a course that failed in Kyron or spent its budget", () => {
    expect(productionStateFor({ ...base, workspace: workspace(14826), draftStatus: "error" }).stage).toBe("blocked");
    // Checked only from pasted content: Kyron's error still counts.
    expect(
      productionStateFor({ ...base, workspace: workspace(14826), draftStatus: "error", lessonRun: run({ source: "manual" }) }).stage,
    ).toBe("blocked");
    expect(productionStateFor({ ...base, costUsd: 1.2, workspace: workspace(14826) })).toMatchObject({
      stage: "blocked",
      needs: ["Raise QA_COURSE_BUDGET_USD or stop this course"],
    });
  });

  it("asks for no human checks or decisions on a generated Kyron course", () => {
    const kyron = (overrides: Partial<StoredQaRun>) =>
      run({ source: "kyron_mcp", target: "lesson", renderApproval: null, ...overrides });
    const pendingCheck = { criterionId: "tutor", title: "Tutor", status: "pending" as const, note: null, decidedBy: null, decidedAt: null };
    const escalated = { id: "f1", status: "escalated" } as StoredQaRun["findings"][number];
    const at = (lessonRun: StoredQaRun) =>
      productionStateFor({ ...base, workspace: workspace(14826), draftStatus: "done", lessonRun });

    // An older run may still carry human checks; nobody is asked to record them.
    expect(at(kyron({ humanChecks: [pendingCheck], findings: [escalated] }))).toMatchObject({
      stage: "review",
      needs: ["Render and check the video"],
    });
    expect(at(kyron({ stage: "escalated", stageMessage: "1 finding(s) need a person's decision.", findings: [escalated] }))).toMatchObject({
      stage: "review",
      needs: [],
    });
    expect(at(kyron({ stage: "verified" }))).toMatchObject({
      stage: "ready",
      stageMessage: "Script and video narration checks passed.",
    });

    // Pasted lessons and course setups keep their decisions.
    expect(at(run({ source: "manual", target: "lesson", stage: "escalated", findings: [escalated] })).needs).toEqual([
      "Decide 1 escalated finding(s)",
    ]);
  });

  it("asks for Render now on a course approved while rendering was off", () => {
    const approvedOff = run({
      source: "kyron_mcp",
      target: "lesson",
      renderApproval: {
        status: "approved",
        requestedAt: "",
        snapshotId: "s",
        decidedBy: "CPE Admin",
        decidedAt: "",
        rendersAllowed: 2,
        renderingOff: true,
      },
    });

    // Rendering is on by default now, but such a course renders only when a person asks.
    expect(productionStateFor({ ...base, workspace: workspace(14855), draftStatus: "done", lessonRun: approvedOff })).toMatchObject({
      stage: "review",
      needs: ["Approved while video rendering was off: choose Render now on Check content & scenes (rendering must be on)"],
    });
  });

  it("reports a failed video on the lesson run once QA checked the template from Kyron", () => {
    const rendered = run({
      source: "kyron_mcp",
      media: { fileName: "Kyron render", byteSize: 0, source: "kyron_mcp", status: "failed", transcript: null, message: "x" },
    });

    // One failed video turns Kyron's whole draft to "error"; the template was generated.
    expect(productionStateFor({ ...base, workspace: workspace(14826), draftStatus: "error", lessonRun: rendered })).toMatchObject({
      stage: "review",
      needs: ["The render failed; run QA again and approve a new render"],
    });
    expect(
      productionStateFor({
        ...base,
        workspace: workspace(14826),
        draftStatus: "started",
        lessonRun: run({ source: "kyron_mcp", stage: "video", pendingSteps: [{ kind: "video_poll", attempt: 2 }] }),
      }).stage,
    ).toBe("video");
  });
});

describe("course budget share", () => {
  it("is the course's spend over its budget, and 0 without a production job", async () => {
    spend.budgetUsd = null;
    spend.costUsd = 0.7;
    expect(await courseBudgetShareUsed("ws-1")).toBe(0);

    spend.budgetUsd = 2;
    spend.costUsd = 1;
    expect(await courseBudgetShareUsed("ws-1")).toBe(0.5);

    spend.budgetUsd = 0;
    expect(await courseBudgetShareUsed("ws-1")).toBe(1);
  });
});
