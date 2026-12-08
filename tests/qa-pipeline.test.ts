import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { KyronMcpError, KyronNotConnectedError } from "@/server/kyron-mcp/errors";
import { ContentConflictError, RenderNotSentError } from "@/server/qa/content-errors";
import type { LessonContentSource, VideoJobStatus, VideoPollState } from "@/server/qa/content-sources";
import type { EvaluationInput, EvaluationOutput } from "@/server/qa/evaluators/types";
import type { LessonPacket, StoredQaRun } from "@/server/qa/types";
import type { Revision } from "@/server/qa/revision-agent";
import type { DraftWorkspace, KyronCourseReview, QaActivity, QaFinding, QaLesson, QaLessonSnapshot } from "@/types/api";

const mocks = vi.hoisted(() => ({
  setupSource: null as unknown,
  kyronSource: null as unknown,
  budgetProblem: null as string | null,
  // The share of the course's model budget spent (1 is all of it).
  budgetShare: 0,
  // Thrown once by the next budget read.
  budgetError: null as Error | null,
  verdict: "resolves" as string,
  // One verdict per verifier call, in order; then `verdict`.
  verdicts: [] as string[],
  transcripts: [] as string[],
  // Render status results (or errors to throw), in order.
  videoStatuses: [] as Array<VideoJobStatus | Error>,
  // Run the real structural rules instead of a passing stub.
  realStructural: false,
  // Thrown by every call of the revision agent while set.
  reviseError: null as string | null,
  // The saved Kyron sign-in (null: Kyron is not connected). Kyron's own
  // tools still refuse every call: only the saved record is faked.
  signIn: null as null | { access: "write" | "read_only"; connectedAt: string; connectedBy: string },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/server/logging/writer", () => ({ logEvent: vi.fn(), recordLlmUsage: vi.fn() }));
vi.mock("@/server/qa/repository", async () =>
  (await import("./helpers/in-memory-qa-repository")).createInMemoryQaRepository(),
);
vi.mock("@/server/drafts/workspaces/repository", () => ({
  getDraftWorkspaceById: vi.fn(),
  findWorkspaceOwnerByKyronDraftId: vi.fn(),
  updateDraftWorkspace: vi.fn(),
}));
vi.mock("@/server/qa/workspace-references", () => ({ loadWorkspaceReferences: vi.fn(async () => []) }));
vi.mock("@/server/kyron-mcp/service", async () => {
  const { KyronNotConnectedError } = await import("@/server/kyron-mcp/errors");
  const notConnected = async () => {
    throw new KyronNotConnectedError();
  };

  return {
    withKyronReader: notConnected,
    withKyronWriter: notConnected,
    kyronAccess: async () => mocks.signIn?.access ?? "not_connected",
    savedKyronSignIn: async () => mocks.signIn,
  };
});
vi.mock("@/server/production/service", () => ({
  courseBudgetProblem: async () => {
    const error = mocks.budgetError;

    if (error) {
      // Fails once, then reads normally.
      mocks.budgetError = null;
      throw error;
    }

    return mocks.budgetProblem;
  },
  courseBudgetShareUsed: async () => mocks.budgetShare,
  ensureProductionJob: async () => undefined,
}));
vi.mock("@/server/qa/defects", () => ({ recordDefect: vi.fn() }));
// The picture check's model: a picture shows stray text when its bytes say "palette".
vi.mock("@/server/qa/scene-pictures", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/qa/scene-pictures")>()),
  inspectPicture: async (picture: { bytes: Uint8Array }) => {
    const stray = new TextDecoder().decode(picture.bytes).includes("palette");

    return {
      stray,
      description: stray ? "A color palette with hex codes along the right edge." : "",
      usage: { purpose: "qa.pictures", inputTokens: 500, outputTokens: 60, reasoningTokens: 0 },
    };
  },
}));
vi.mock("@/server/qa/verifier", () => ({
  VERIFIER_NAME: "QA verifier",
  verifyChanges: async ({ changes }: { changes: unknown[] }) => {
    const verdict = mocks.verdicts.shift() ?? mocks.verdict;

    return {
      verdicts: changes.map((_, index) => ({ index, verdict, explanation: "Checked against the reference." })),
      usage: { purpose: "qa.verify", inputTokens: 30, outputTokens: 10, reasoningTokens: 5 },
    };
  },
}));
vi.mock("@/server/qa/evaluators/media", () => ({
  evaluateNarrationMatch: async (_snapshot: unknown, transcript: string) => {
    const wrong = transcript.includes("MISMATCH");

    return {
      checks: [{ criterionId: "media.narration-match", evaluator: "media", activityId: null, status: wrong ? "fail" : "pass", summary: "" }],
      findings: wrong
        ? [{
            criterionId: "media.narration-match",
            evaluator: "media",
            activityId: null,
            fieldPath: null,
            severity: "major",
            observedText: transcript,
            expectedBehavior: "The video says the script.",
            rationale: "The narration differs.",
            evidence: [],
            retest: "Render again.",
          }]
        : [],
      usage: [],
    };
  },
}));

vi.mock("@/server/qa/content-sources", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/server/qa/content-sources")>();

  return {
    ...original,
    resolveContentSource: async (kind: "manual" | "kyron_mcp" | "workspace_setup", lesson: QaLesson) => {
      if (kind === "workspace_setup") {
        return mocks.setupSource;
      }

      return kind === "kyron_mcp" && mocks.kyronSource ? mocks.kyronSource : original.resolveContentSource(kind, lesson);
    },
  };
});

vi.mock("@/server/qa/evaluators", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/server/qa/evaluators")>();

  return {
    ...original,
    SCRIPT_EVALUATORS: {
      course_setup: fakeCourseSetup,
      structural: (input: EvaluationInput) =>
        mocks.realStructural
          ? original.SCRIPT_EVALUATORS.structural(input)
          : passing("structural", [
              "structure.required-fields",
              "structure.no-placeholders",
              "structure.question-integrity",
              "structure.scene-setup",
              "structure.teaching-content",
            ])(input),
      length: original.SCRIPT_EVALUATORS.length,
      assessment: passing("assessment", ["assessment.key-correct", "assessment.single-best-answer"]),
      fidelity: fakeFidelity,
      consistency: fakeConsistency,
      alignment: passing("alignment", ["alignment.objective-coverage", "pedagogy.audience-fit"]),
    },
  };
});

vi.mock("@/server/qa/revision-agent", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/server/qa/revision-agent")>();

  return {
    ...original,
    reviseContent: async ({ findings, snapshot }: { findings: QaFinding[]; snapshot: QaLessonSnapshot }) => {
      if (mocks.reviseError) {
        throw new Error(mocks.reviseError);
      }

      return {
        revisions: findings.flatMap((finding) => fakeRevision(finding, snapshot) ?? []),
        unresolved: [],
        usage: { purpose: "qa.revision", inputTokens: 40, outputTokens: 20, reasoningTokens: 5 },
        model: "gpt-6-luna",
      };
    },
  };
});

import { getDraftWorkspaceById } from "@/server/drafts/workspaces/repository";
import { logEvent } from "@/server/logging/writer";
import { buildSetupPacket } from "@/server/qa/course-setup-fields";
import { driveQaRunsUntil, processNextStep, startQaRun } from "@/server/qa/pipeline";
import * as repository from "@/server/qa/repository";
import {
  applySetupSuggestion,
  approveRender,
  assertSetupReadyForSubmission,
  decideFinding,
  getCourseReview,
  getQaMetrics,
  getRunDetail,
  listEscalations,
  listRunSummaries,
  QaConflictError,
  QaSubmissionGateError,
  QaValidationError,
  restartChecksStoppedForKyronSignIn,
} from "@/server/qa/service";
import { buildSnapshot, readActivityField, reviewFingerprint, writeActivityField } from "@/server/qa/snapshot";

const store = repository as unknown as { reset(): void };
const user = { id: "owner-1", name: "Tester", email: "t@example.com", role: "admin" as const };
const lessonPacket: LessonPacket = {
  lesson: {
    title: "Overfitting",
    description: null,
    audience: "Students",
    learningObjectives: ["Explain overfitting."],
    durationSeconds: 480,
    assetType: "lesson",
  },
  activities: [
    {
      id: "intro",
      title: null,
      type: "instruction",
      narration: "Increasing training accuracy always improves performance on unseen data.",
      onScreenText: null,
      question: null,
      tutorGuidance: null,
      media: [],
    },
  ],
  references: [{ title: "Ref", text: "Training accuracy does not always improve unseen performance." }],
};

beforeEach(() => {
  store.reset();
  delete process.env.QA_RUN_TOKEN_BUDGET;
  process.env.QA_AUDIT_RATE = "0";
  process.env.QA_VIDEO_POLL_MS = "0";
  process.env.QA_STEP_RETRY_MS = "0";
  mocks.kyronSource = null;
  mocks.budgetProblem = null;
  mocks.budgetShare = 0;
  mocks.budgetError = null;
  mocks.verdict = "resolves";
  mocks.verdicts = [];
  mocks.transcripts = [];
  mocks.videoStatuses = [];
  mocks.realStructural = false;
  mocks.reviseError = null;
  mocks.signIn = null;
});

afterEach(() => {
  delete process.env.QA_AUDIT_RATE;
});

describe("course-setup QA inside generation", () => {
  it("applies a safe fix to the workspace and verifies it", async () => {
    const setup = fakeSetupSource({ learningObjective: "Understand overfitting." });
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "workspace_setup",
      target: "course_setup",
    });
    const finished = await runToCompletion(run.id);

    expect(finished.stage).toBe("passed");
    expect(firstFinding(finished)).toMatchObject({ status: "fixed", repairAttempts: 1 });
    expect(setup.current().learningObjective).toBe(
      "Explain how training and test accuracy reveal overfitting.",
    );
    expect(finished.humanChecks).toEqual([]);
    expect(finished.usageByPurpose["qa.revision"]).toMatchObject({ calls: 1 });

    const [revised, read] = await versionsOf(finished.lessonId);

    expect(read).toMatchObject({ versionNumber: 1, status: "applied", author: "Workspace course setup", changes: [] });
    expect(revised).toMatchObject({
      versionNumber: 2,
      status: "applied",
      author: "QA revision agent",
      model: "gpt-6-luna",
      parentVersionId: read.id,
      changes: [
        {
          fieldPath: "setup.learningObjective",
          before: "Understand overfitting.",
          after: "Explain how training and test accuracy reveal overfitting.",
          criterionIds: ["setup.objective-measurable"],
        },
      ],
    });
  });

  it("records a change made in the workspace as a new version", async () => {
    const setup = fakeSetupSource({ learningObjective: "Explain overfitting." });
    const lesson = await saveLesson("ws-1");
    const start = () =>
      startQaRun({ createdBy: "Tester", lesson, snapshot: null, source: "workspace_setup", target: "course_setup" });

    await runToCompletion((await start()).id);
    setup.edit({ audience: "Data science bootcamp students" });
    await runToCompletion((await start()).id);

    const versions = await versionsOf(lesson.id);

    expect(versions).toHaveLength(2);
    expect(versions[0]).toMatchObject({
      versionNumber: 2,
      author: "Edited in the workspace",
      changes: [{ fieldPath: "setup.audience", before: "High-school students", after: "Data science bootcamp students" }],
    });
  });

  it("fixes a critical setup problem automatically, without waiting for a person", async () => {
    const setup = fakeSetupSource({ learningObjective: "Understand overfitting.", description: "OFF-TOPIC" });
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "workspace_setup",
      target: "course_setup",
    });
    const finished = await runToCompletion(run.id);

    expect(finished.stage).toBe("passed");
    expect(finished.findings.find((finding) => finding.severity === "critical")).toMatchObject({
      status: "fixed",
      escalationReason: null,
    });
    expect(setup.current().description).toBe("How training and test accuracy diverge.");

    const versions = await versionsOf(finished.lessonId);

    expect(versions.some((version) => version.status === "proposed")).toBe(false);
    expect(versions[0]).toMatchObject({ status: "applied", author: "QA revision agent" });
    expect(versions[0].changes.map((change) => change.fieldPath).sort()).toEqual([
      "setup.description",
      "setup.learningObjective",
    ]);
  });

  it("gates Kyron submission on a current, passing setup check", async () => {
    // A blocking problem the revision agent cannot fix still stops submission.
    fakeSetupSource({ learningObjective: "Explain overfitting.", description: "UNFIXABLE" });
    const workspace = fakeWorkspace("ws-2");

    await expect(assertSetupReadyForSubmission({ override: false, user, workspace })).rejects.toBeInstanceOf(
      QaSubmissionGateError,
    );
    await expect(assertSetupReadyForSubmission({ override: true, user, workspace })).resolves.toBeUndefined();

    fakeSetupSource({ learningObjective: "Explain overfitting." });

    await expect(
      assertSetupReadyForSubmission({ override: false, user, workspace: fakeWorkspace("ws-3") }),
    ).resolves.toBeUndefined();
  });

  it("asks to submit again when the check used most of the request, before logging an override", async () => {
    const late = Date.now() - 151_000;

    fakeSetupSource({ learningObjective: "Explain overfitting." });
    await expect(
      assertSetupReadyForSubmission({ override: false, startedAt: late, user, workspace: fakeWorkspace("ws-4") }),
    ).rejects.toMatchObject({ reason: "checking", message: expect.stringContaining("Submit again") });

    fakeSetupSource({ learningObjective: "Explain overfitting.", description: "UNFIXABLE" });
    const workspace = fakeWorkspace("ws-5");

    await expect(
      assertSetupReadyForSubmission({ override: true, startedAt: late, user, workspace }),
    ).rejects.toMatchObject({ reason: "checking" });

    const run = await repository.getLatestWorkspaceRun("ws-5", "course_setup");

    expect(run?.events.some((event) => event.message.includes("unresolved quality findings"))).toBe(false);
    // The retry passes the settled check at once.
    await expect(assertSetupReadyForSubmission({ override: true, user, workspace })).resolves.toBeUndefined();
  });
});

describe("applying a course-setup suggestion", () => {
  const SUGGESTED = "Explain how training and test accuracy reveal overfitting.";

  // A finished setup check on ws-1 with one minor objective suggestion.
  async function checkedSetup(workspace: Partial<DraftWorkspace> = {}) {
    const setup = fakeSetupSource({ learningObjective: "Classify models as overfit or not." });

    vi.mocked(getDraftWorkspaceById).mockResolvedValue({
      ...fakeWorkspace("ws-1"),
      status: "editing",
      ...workspace,
    } as DraftWorkspace);

    const run = await runToCompletion(
      (
        await startQaRun({
          createdBy: "Tester",
          lesson: await saveLesson("ws-1"),
          snapshot: null,
          source: "workspace_setup",
          target: "course_setup",
        })
      ).id,
    );

    return { finding: firstFinding(run), run, setup };
  }

  it("leaves a minor suggestion for a person and still passes", async () => {
    const { finding, run, setup } = await checkedSetup();

    expect(run.stage).toBe("passed");
    expect(finding).toMatchObject({
      severity: "minor",
      status: "open",
      proposedPatch: { fieldPath: "setup.learningObjective", proposedValue: SUGGESTED },
    });
    expect(setup.current().learningObjective).toBe("Classify models as overfit or not.");
    expect(run.usageByPurpose["qa.revision"]).toBeUndefined();
  });

  it("applies it from the draft page, then verifies and re-checks the setup", async () => {
    const { finding, run, setup } = await checkedSetup();
    // A fixed clock, so the new step's start time can be checked exactly.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse("2026-12-07T11:30:00.000Z"));

    let response: Awaited<ReturnType<typeof applySetupSuggestion>>;

    try {
      response = await applySetupSuggestion("ws-1", finding.id, user);
    } finally {
      vi.useRealTimers();
    }

    expect(response.setup?.pendingStepCount).toBeGreaterThan(0);
    expect(firstFinding(response.setup!.run)).toMatchObject({ status: "accepted", decision: { outcome: "accepted" } });
    // The page shows the work that just started, not the settled "passed"
    // message, with its clocks starting now.
    expect(response.setup?.run).toMatchObject({
      stage: "repairing",
      stageMessage: "Revising the content…",
      currentStep: "revise",
      stageSince: "2026-12-07T11:30:00.000Z",
      busySince: "2026-12-07T11:30:00.000Z",
    });

    const finished = await runToCompletion(run.id);

    expect(finished.stage).toBe("passed");
    expect(firstFinding(finished)).toMatchObject({ status: "fixed", decision: { outcome: "accepted" } });
    expect(setup.current().learningObjective).toBe(SUGGESTED);

    const [applied] = await versionsOf(finished.lessonId);

    expect(applied).toMatchObject({
      status: "applied",
      author: "QA revision agent, approved by a person",
      changes: [{ fieldPath: "setup.learningObjective", after: SUGGESTED }],
    });
  });

  it("refuses when the field changed since the check, leaving the suggestion open", async () => {
    const { finding, run, setup } = await checkedSetup();

    setup.edit({ learningObjective: "Describe what overfitting looks like." });

    await expect(applySetupSuggestion("ws-1", finding.id, user)).rejects.toThrow(/changed since QA checked it/);

    const after = await repository.getRun(run.id);

    expect(after).toMatchObject({ stage: "passed", pendingSteps: [] });
    expect(firstFinding(after!)).toMatchObject({ status: "open" });
    expect(setup.current().learningObjective).toBe("Describe what overfitting looks like.");
  });

  it("refuses after submission and while a check is running", async () => {
    const submitted = await checkedSetup({ kyronDraftId: 14853 });

    await expect(applySetupSuggestion("ws-1", submitted.finding.id, user)).rejects.toBeInstanceOf(QaConflictError);

    const { finding, run } = await checkedSetup();

    await repository.updateRun(run.id, (current) => ({ ...current, pendingSteps: [{ kind: "finalize" }] }));
    await expect(applySetupSuggestion("ws-1", finding.id, user)).rejects.toThrow(/Wait for the current check/);
  });

  it("keeps the suggestion open, not escalated, when the field changes before the write", async () => {
    const { finding, run, setup } = await checkedSetup();

    await applySetupSuggestion("ws-1", finding.id, user);
    setup.edit({ learningObjective: "Describe what overfitting looks like." });

    const finished = await runToCompletion(run.id);

    expect(finished.stage).toBe("passed");
    expect(firstFinding(finished)).toMatchObject({
      status: "open",
      proposedPatch: null,
      escalationReason: expect.stringContaining("changed since it was checked"),
    });
    expect(setup.current().learningObjective).toBe("Describe what overfitting looks like.");
    expect(finished.events.some((event) => event.message.startsWith("Did not apply the suggestion for"))).toBe(true);
    expect(finished.events.some((event) => event.message.startsWith("Escalated"))).toBe(false);
  });

  it("refuses to apply when the QA budget is spent, leaving the setup passed", async () => {
    const { finding, run, setup } = await checkedSetup();

    mocks.budgetProblem = "This course reached its QA budget.";

    await expect(applySetupSuggestion("ws-1", finding.id, user)).rejects.toThrow(/QA budget.*not applied/);
    expect(await repository.getRun(run.id)).toMatchObject({ stage: "passed", pendingSteps: [] });
    expect(setup.current().learningObjective).toBe("Classify models as overfit or not.");
  });

  it("finishes as passed when the budget runs out before the write", async () => {
    const { finding, run, setup } = await checkedSetup();

    await applySetupSuggestion("ws-1", finding.id, user);
    mocks.budgetProblem = "This course reached its QA budget.";

    const finished = await runToCompletion(run.id);

    expect(finished.stage).toBe("passed");
    expect(firstFinding(finished)).toMatchObject({
      status: "open",
      escalationReason: "Not applied: This course reached its QA budget.",
    });
    expect(setup.current().learningObjective).toBe("Classify models as overfit or not.");
  });

  it("finishes as passed when the budget runs out after the write", async () => {
    const { finding, run, setup } = await checkedSetup();

    await applySetupSuggestion("ws-1", finding.id, user);
    await processNextStep(run.id); // revise writes the change
    mocks.budgetProblem = "This course reached its QA budget.";

    const finished = await runToCompletion(run.id);

    expect(finished.stage).toBe("passed");
    expect(firstFinding(finished)).toMatchObject({
      status: "open",
      proposedPatch: null,
      escalationReason: "Applied, but not re-checked: This course reached its QA budget.",
    });
    expect(setup.current().learningObjective).toBe(SUGGESTED);
  });

  it("makes an admin's Accept change in the full report apply a minor finding", async () => {
    const { finding, run, setup } = await checkedSetup();

    await decideFinding(run.id, finding.id, { outcome: "accepted", reason: "" }, user);

    const finished = await runToCompletion(run.id);

    expect(firstFinding(finished)).toMatchObject({ status: "fixed" });
    expect(setup.current().learningObjective).toBe(SUGGESTED);
  });
});

describe("generated-lesson QA", () => {
  it("waits for Kyron MCP lesson access instead of failing", async () => {
    const run = await startQaRun({
      createdBy: "Course launcher",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });
    const finished = await runToCompletion(run.id);

    expect(finished.stage).toBe("blocked");
    expect(finished.stageMessage).toContain("Kyron is not connected");
  });

  it("marks a check stopped because Kyron is not connected, so connecting Kyron starts it again", async () => {
    const run = await startQaRun({
      createdBy: "Course launcher",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });
    const finished = await runToCompletion(run.id);

    // Only the cause is kept: what happens next depends on later events.
    expect(finished).toMatchObject({
      stage: "blocked",
      stopCause: "kyron_sign_in",
      stageMessage: "QA stopped: Kyron is not connected.",
    });

    const detail = await getRunDetail(run.id, user);

    expect(detail.run.stopCause).toBe("kyron_sign_in");
    expect(detail.kyronRestart).toBe("on_connect");
    // Not a missing write permission: there is no connection at all.
    expect(detail).toMatchObject({ writeBlockedBy: "kyron_not_connected", videoBlockedBy: "kyron_not_connected" });
  });

  it("says what happens next to a check stopped for the Kyron sign-in, from the current state", async () => {
    const run = await startQaRun({
      createdBy: "Course launcher",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });
    const stopped = await runToCompletion(run.id);
    const stoppedAt = Date.parse(stopped.completedAt!);
    const restart = async () => (await getRunDetail(run.id, user)).kyronRestart;

    // A sign-in made before the check began is the one that failed: it needs a new one.
    mocks.signIn = { access: "write", connectedAt: new Date(stoppedAt - 60_000).toISOString(), connectedBy: "Admin" };
    expect(await restart()).toBe("on_connect");

    // Connected since: QA starts the check again by itself.
    mocks.signIn = { access: "write", connectedAt: new Date(stoppedAt + 60_000).toISOString(), connectedBy: "Admin" };
    expect(await restart()).toBe("starting");

    // More than a week after the stop, only Run QA again starts it.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(stoppedAt + 8 * 24 * 60 * 60 * 1000);

    try {
      expect(await restart()).toBe("run_again");
    } finally {
      vi.useRealTimers();
    }

    // Once a newer check of the course exists, this one says so.
    await startQaRun({
      createdBy: "Tester",
      lesson: (await repository.getLesson(stopped.lessonId))!,
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });
    expect(await restart()).toBe("replaced");
  });

  it("names a saved sign-in that no longer works, and marks that stop too", async () => {
    fakeKyronSource(fixedPacket());
    (mocks.kyronSource as { readLesson: () => Promise<never> }).readLesson = async () => {
      throw new KyronMcpError("KYRON_MCP_NOT_CONNECTED", "The Kyron sign-in expired. Connect Kyron again.");
    };

    const run = await startQaRun({
      createdBy: "Course launcher",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });

    const finished = await runToCompletion(run.id);

    // Staff read the cause; Kyron's own words ("Connect Kyron again", for the
    // admin) go on the QA record.
    expect(finished).toMatchObject({
      stage: "blocked",
      stopCause: "kyron_sign_in",
      stageMessage: "QA stopped: the Kyron sign-in no longer works.",
    });
    expect(finished.events.map((event) => event.message)).toContain(
      "Details: The Kyron sign-in expired. Connect Kyron again.",
    );
  });

  it("does not mark a stop that connecting Kyron would not lift", async () => {
    fakeKyronSource(fixedPacket());
    (mocks.kyronSource as { readLesson: () => Promise<never> }).readLesson = async () => {
      throw new KyronMcpError("KYRON_MCP_NOT_CONFIGURED", "KYRON_OAUTH_CLIENT_ID is not set.");
    };

    const run = await startQaRun({
      createdBy: "Course launcher",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });
    const finished = await runToCompletion(run.id);

    expect(finished).toMatchObject({ stage: "blocked", stageMessage: "KYRON_OAUTH_CLIENT_ID is not set." });
    expect(finished.stopCause ?? null).toBeNull();
    expect((await getRunDetail(run.id, user)).run.stopCause).toBeNull();
  });

  it("proposes fixes for pasted lesson content without changing it", async () => {
    const lesson = await saveLesson("ws-1");
    const snapshot = await repository.saveSnapshot(
      buildSnapshot({ createdBy: "Tester", lessonId: lesson.id, packet: lessonPacket, source: "manual" }),
    );
    const run = await startQaRun({ createdBy: "Tester", lesson, snapshot, source: "manual", target: "lesson" });
    const finished = await runToCompletion(run.id);

    expect(finished.stage).toBe("changes_proposed");
    expect(firstFinding(finished)).toMatchObject({
      status: "open",
      proposalAttempted: true,
      proposedPatch: { proposedValue: expect.stringContaining("does not always improve") },
    });
    expect(finished.humanChecks.map((check) => check.criterionId)).toEqual([
      "media.visuals",
      "tutor.runtime-behavior",
    ]);

    const [proposed, pasted] = await versionsOf(lesson.id);
    const detail = await repository.getContentVersion(proposed.id);

    expect(pasted).toMatchObject({ status: "applied", author: "Pasted by Tester" });
    expect(proposed).toMatchObject({ status: "proposed", parentVersionId: pasted.id });
    expect(detail?.content.activities[0].narration).toContain("does not always improve");
    expect((await repository.getSnapshot(snapshot.id))?.activities[0].narration).toContain("always improves");
  });

  it("applies, re-reads and re-checks a fix when the lesson is writable", async () => {
    const kyron = fakeKyronSource(lessonPacket);
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });
    const finished = await runToCompletion(run.id);

    expect(finished.stage).toBe("awaiting_approval");
    expect(finished.renderApproval).toMatchObject({ status: "pending", snapshotId: finished.snapshotId });
    expect(firstFinding(finished)).toMatchObject({ status: "fixed", repairAttempts: 1 });
    expect(kyron.narration()).toContain("does not always improve");

    const [revised, generated] = await versionsOf(finished.lessonId);

    expect(generated).toMatchObject({ author: "Kyron generation", status: "applied" });
    expect(revised).toMatchObject({
      author: "QA revision agent",
      changes: [{ activityId: "intro", fieldPath: "narration", after: expect.stringContaining("does not always improve") }],
    });
  });

  it("escalates instead of overwriting a concurrent edit", async () => {
    const kyron = fakeKyronSource(lessonPacket);
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });

    // Read the lesson and run the checks, then simulate a person editing it.
    for (let step = 0; step < 7; step += 1) {
      await processNextStep(run.id);
    }

    kyron.setNarration("A person rewrote this: training accuracy always improves results.");

    const finished = await runToCompletion(run.id);

    // The escalation is on the QA record; the approval message counts nothing.
    expect(finished.stage).toBe("awaiting_approval");
    expect(finished.stageMessage).toBe(
      "QA finished checking and fixing the course. Check its content and scenes, then approve it.",
    );
    expect(firstFinding(finished)).toMatchObject({ status: "escalated" });
    expect(firstFinding(finished).escalationReason).toContain("changed since it was checked");
    expect((await versionsOf(finished.lessonId)).map((version) => version.author)).toEqual(["Kyron generation"]);
  });

  it("fixes the scene that says the wrong thing, verifies it and records the scene change", async () => {
    const kyron = fakeKyronSource(scenePacket());
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });
    const finished = await runToCompletion(run.id);
    const [revised] = await versionsOf(finished.lessonId);

    expect(finished.stage).toBe("awaiting_approval");
    expect(kyron.scene("s2")).toContain("does not always improve");
    expect(kyron.scene("s1")).toBe("Overfitting means memorizing noise.");
    expect(revised.changes).toMatchObject([{ activityId: "intro", fieldPath: "scenes.s2.narration" }]);
    expect(finished.events.some((event) => event.message.startsWith("QA verifier: 1 resolves"))).toBe(true);
    expect(finished.usageByPurpose["qa.verify"]).toMatchObject({ calls: 1 });
  });

  it("rewrites nonsense narration instead of only noting it", async () => {
    mocks.realStructural = true;

    const packet = scenePacket();
    const activity = packet.activities[0];
    const scenes = (activity.scenes ?? []).map((scene) => (scene.id === "s1" ? { ...scene, narration: "abcdef" } : scene));
    const kyron = fakeKyronSource({
      ...packet,
      activities: [{ ...activity, scenes, narration: scenes.map((scene) => scene.narration).join("\n\n") }],
    });
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });
    const finished = await runToCompletion(run.id);

    expect(finished.findings.find((finding) => finding.criterionId === "structure.no-placeholders")).toMatchObject({
      severity: "major",
      status: "fixed",
      activityId: "intro",
      fieldPath: "scenes.s1.narration",
    });
    expect(kyron.scene("s1")).toBe("Overfitting is when a model memorizes noise in its training data.");
    expect(finished.stage).toBe("awaiting_approval");
  });

  it("fills a blank text slide, and blanks it again when the independent check rejects the text", async () => {
    mocks.realStructural = true;

    const packet = scenePacket();
    const activity = packet.activities[0];
    const blank = { layout: "text_center", hasImage: false, generationFailed: false };
    const scenes = (activity.scenes ?? []).map((scene) =>
      scene.id === "s1" ? { ...scene, onScreenText: null, ...blank } : { ...scene, layout: "image_left", hasImage: true, generationFailed: false },
    );
    const withBlankSlide = { ...packet, activities: [{ ...activity, scenes }] };
    const accepted = fakeKyronSource(withBlankSlide);

    const run = await startQaRun({ createdBy: "Tester", lesson: await saveLesson("ws-1"), snapshot: null, source: "kyron_mcp", target: "lesson" });
    const finished = await runToCompletion(run.id);

    expect(accepted.slideText("s1")).toBe(SLIDE_TEXT);
    expect(finished.findings.find((finding) => finding.criterionId === "structure.scene-setup")).toMatchObject({
      fieldPath: "scenes.s1.onScreenText",
      severity: "major",
      status: "fixed",
    });

    // The independent check rejects the slide text: QA puts the blank back
    // instead of keeping text it called an error.
    store.reset();
    mocks.verdict = "introduces_error";
    const rejected = fakeKyronSource(withBlankSlide);
    const second = await startQaRun({ createdBy: "Tester", lesson: await saveLesson("ws-1"), snapshot: null, source: "kyron_mcp", target: "lesson" });
    const after = await runToCompletion(second.id);

    expect(rejected.slideText("s1") ?? "").toBe("");
    expect(after.findings.find((finding) => finding.criterionId === "structure.scene-setup")?.status).not.toBe("fixed");
    expect(after.events.some((event) => event.message.startsWith("Reverted"))).toBe(true);
  });

  it("undoes a fix the independent check rejects, tries again, and escalates after two attempts", async () => {
    mocks.verdict = "introduces_error";

    const kyron = fakeKyronSource(lessonPacket);
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });
    const finished = await runToCompletion(run.id);
    const versions = await versionsOf(finished.lessonId);

    expect(kyron.narration()).toContain("always improves");
    expect(kyron.narration()).not.toContain("does not always improve");
    expect(finished.usageByPurpose["qa.revision"]).toMatchObject({ calls: 2 });
    expect(versions.filter((version) => version.author === "QA verifier")).toHaveLength(2);
    expect(firstFinding(finished)).toMatchObject({ status: "escalated", repairAttempts: 2 });
    expect(firstFinding(finished).escalationReason).toContain("Still failing after 2 automatic fixes");
    expect(firstFinding(finished).escalationReason).toContain("independent check rejected the last fix");
  });

  it("fixes a rejected change on the second attempt", async () => {
    mocks.verdicts = ["introduces_error", "resolves"];

    const kyron = fakeKyronSource(lessonPacket);
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });
    const finished = await runToCompletion(run.id);

    expect(finished.stage).toBe("awaiting_approval");
    expect(kyron.narration()).toContain("does not always improve");
    expect(firstFinding(finished)).toMatchObject({ status: "fixed", repairAttempts: 2, escalationReason: null });
  });

  it("waits for approval, then renders and re-renders once when the narration differs", async () => {
    mocks.transcripts = ["MISMATCH: the avatar skipped a sentence", "Training accuracy does not always improve unseen performance."];

    const kyron = fakeKyronSource(fixedPacket(), { video: true });
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });
    const reviewed = await runToCompletion(run.id);

    // The script passed, but nothing is rendered until a person approves.
    expect(reviewed.stage).toBe("awaiting_approval");
    expect(kyron.renders()).toBe(0);

    const approved = await approveRender(run.id, user);

    expect(approved.run).toMatchObject({ stage: "video", renderApproval: { status: "approved", decidedBy: "Tester" } });

    const finished = await runToCompletion(run.id);

    expect(kyron.renders()).toBe(2);
    expect(finished.videoRequests).toBe(2);
    expect(finished.media).toMatchObject({ status: "checked", source: "kyron_mcp" });
    expect(finished.renderOutcome).toMatchObject({ status: "done", render: 2, failedActivityIds: [] });
    // Recorded with the copy of the course the re-render was made from.
    expect(finished.renderOutcome?.snapshotId).toBe(finished.snapshotId);
    expect(finished.findings.find((finding) => finding.evaluator === "media")).toMatchObject({ status: "fixed" });
    // No human checks on a generated Kyron course: the narration check and
    // nothing left unfixed verify it.
    expect(finished.stage).toBe("verified");
    expect(finished.stageMessage).toBe("Script and video narration checks passed.");
  });

  it("records the approval and renders nothing while video rendering is off", async () => {
    const kyron = fakeKyronSource(fixedPacket());
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });

    await runToCompletion(run.id);

    const approved = await approveRender(run.id, user);
    const finished = await runToCompletion(run.id);

    expect(approved.run.renderApproval).toMatchObject({ status: "approved", renderingOff: true });
    expect(finished.stage).not.toBe("awaiting_approval");
    expect(finished.stageMessage).toContain("video rendering is off, so no video was requested");
    expect(finished.pendingSteps).toEqual([]);
    expect(kyron.renders()).toBe(0);
  });

  it("says the Kyron connection, not a switch, stops the render when it has no write permission", async () => {
    const kyron = fakeKyronSource(fixedPacket());

    (mocks.kyronSource as { videoBlockedBy: string }).videoBlockedBy = "kyron_access";

    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });

    await runToCompletion(run.id);

    const approved = await approveRender(run.id, user);
    const events = (await repository.getRun(run.id))?.events ?? [];

    expect(approved).toMatchObject({ videoRenderingOn: false, videoBlockedBy: "kyron_access" });
    expect(
      events.some((event) =>
        event.message.endsWith(
          "no video was requested. Video rendering is off: the Kyron connection has no write permission. The admin can reconnect Kyron on the Kyron page.",
        ),
      ),
    ).toBe(true);
    expect(events.some((event) => event.message.includes("QA_KYRON"))).toBe(false);
    await expect(approveRender(run.id, user)).rejects.toThrow(
      "nothing can be rendered yet. Video rendering is off: the Kyron connection has no write permission.",
    );
    expect(kyron.renders()).toBe(0);
  });

  it("refuses an approval when the lesson changed in Kyron since QA checked it", async () => {
    const kyron = fakeKyronSource(fixedPacket(), { video: true });
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });

    await runToCompletion(run.id);
    kyron.setNarration("Someone edited this in Kyron after QA finished.");

    await expect(approveRender(run.id, user)).rejects.toBeInstanceOf(QaConflictError);
    expect(kyron.renders()).toBe(0);
    expect((await repository.getRun(run.id))?.renderApproval?.status).toBe("pending");
    expect((await repository.getLatestWorkspaceRun("ws-1", "lesson"))?.id).not.toBe(run.id);
  });

  it("never starts a render without an approval, even if one is queued", async () => {
    const kyron = fakeKyronSource(fixedPacket(), { video: true });
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });

    await runToCompletion(run.id);
    await repository.updateRun(run.id, (current) => ({ ...current, pendingSteps: [{ kind: "video_request" }] }));

    const finished = await runToCompletion(run.id);

    expect(kyron.renders()).toBe(0);
    expect(finished.stage).toBe("awaiting_approval");
    expect(finished.events.some((event) => event.message.includes("waits for a person's approval"))).toBe(true);
  });

  it("does not retry a failed render request, so one failure cannot pay twice", async () => {
    const kyron = fakeKyronSource(fixedPacket(), { video: true, failRender: true });
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });

    await runToCompletion(run.id);
    await approveRender(run.id, user);

    const finished = await runToCompletion(run.id);

    expect(kyron.attempts()).toBe(1);
    expect(finished.videoRequests).toBe(1);
    expect(finished.media).toMatchObject({ status: "failed" });
    // Kyron may not have the request: the page keeps showing the content.
    expect(finished.renderOutcome).toMatchObject({ status: "not_sent", render: 1 });
  });

  it("forgets the first render's result while the re-render runs, then records the re-render's", async () => {
    mocks.transcripts = ["MISMATCH: the avatar skipped a sentence", "Training accuracy does not always improve unseen performance."];

    const kyron = fakeKyronSource(fixedPacket(), { video: true });
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });

    await runToCompletion(run.id);
    await approveRender(run.id, user);

    const seen: Array<[string | null, string | null, number | null]> = [];

    for (let step = 0; step < 60; step += 1) {
      const current = await processNextStep(run.id);

      if (!current) {
        break;
      }

      seen.push([current.pendingSteps[0]?.kind ?? null, current.renderOutcome?.status ?? null, current.renderOutcome?.render ?? null]);

      if (current.pendingSteps.length === 0) {
        break;
      }
    }

    // After the first render: done. Once the re-render is requested, no
    // result until it is done too.
    const firstDone = seen.findIndex((entry) => entry[0] === "media_check" && entry[1] === "done" && entry[2] === 1);

    expect(firstDone).toBeGreaterThan(-1);
    expect(seen.slice(firstDone).some(([kind, status]) => kind === "video_poll" && status === null)).toBe(true);
    expect(seen.filter(([kind]) => kind === "video_poll").every(([, status]) => status === null)).toBe(true);
    expect(seen.at(-1)).toEqual([null, "done", 2]);
    expect(kyron.renders()).toBe(2);
  });

  it("records a failed render by name and does not check the captions of the rest", async () => {
    const failure = 'Kyron could not render the video for "Introduction".';

    mocks.videoStatuses = [{ status: "pending" }, { status: "failed", message: failure, activityIds: ["504101"] }];

    const kyron = fakeKyronSource(fixedPacket(), { video: true });
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });

    await runToCompletion(run.id);
    await approveRender(run.id, user);

    const finished = await runToCompletion(run.id);

    expect(kyron.renders()).toBe(1);
    expect(kyron.captionReads()).toBe(0);
    expect(finished.media).toMatchObject({ status: "failed", message: failure, fileName: "Kyron render" });
    expect(finished.renderOutcome).toMatchObject({ status: "failed", render: 1, failedActivityIds: ["504101"] });
    expect(finished.stageMessage).toContain(failure);
    expect(finished.events.some((event) => event.level === "error" && event.message.includes(failure))).toBe(true);
  });

  it("waits past the previous render's result until the new one is seen in progress", async () => {
    // Right after the request Kyron still shows the old failure.
    mocks.videoStatuses = [{ status: "failed", message: "old failure" }, { status: "pending" }, { status: "done" }];

    const kyron = fakeKyronSource(fixedPacket(), { video: true });
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });

    await runToCompletion(run.id);
    await approveRender(run.id, user);

    const finished = await runToCompletion(run.id);

    expect(kyron.statusChecks()).toBe(3);
    expect(finished.media).toMatchObject({ status: "checked" });
    expect(finished.videoRequests).toBe(1);
    expect(finished.renderOutcome).toMatchObject({ status: "done", render: 1 });
  });

  it("accepts a finished result after 10 checks when the render was never seen in progress", async () => {
    mocks.videoStatuses = Array.from({ length: 12 }, () => ({ status: "done" as const }));

    const kyron = fakeKyronSource(fixedPacket(), { video: true });
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });

    await runToCompletion(run.id);
    await approveRender(run.id, user);

    const finished = await runToCompletion(run.id);

    expect(kyron.statusChecks()).toBe(10);
    // The source is told when the tenth check's result will count.
    expect(kyron.resultCounts()).toEqual([...Array.from({ length: 9 }, () => false), true]);
    expect(finished.media).toMatchObject({ status: "checked" });
  });

  it("checks again after a Kyron hiccup instead of giving up on a paid render", async () => {
    const hiccup = () => new KyronMcpError("KYRON_MCP_UNAVAILABLE", "Kyron MCP timed out.", true);

    mocks.videoStatuses = [{ status: "pending" }, hiccup(), hiccup(), hiccup(), { status: "done" }];

    const kyron = fakeKyronSource(fixedPacket(), { video: true });
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });

    await runToCompletion(run.id);
    await approveRender(run.id, user);

    const finished = await runToCompletion(run.id);

    expect(kyron.renders()).toBe(1);
    expect(finished.media).toMatchObject({ status: "checked" });
    expect(finished.events.filter((event) => event.message.includes("checking again"))).toHaveLength(3);
  });

  it("gives a render's first check the state read before the request, then each check the last one's", async () => {
    mocks.videoStatuses = [
      { status: "pending", pollState: { staleFailures: [], sawRendering: true } },
      { status: "pending", pollState: { staleFailures: [], sawRendering: true, staleWaits: 1 } },
      { status: "done", pollState: { staleFailures: [] } },
    ];

    const kyron = fakeKyronSource(fixedPacket(), { video: true, baseline: { staleFailures: ["intro"] } });
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });

    await runToCompletion(run.id);
    await approveRender(run.id, user);
    await runToCompletion(run.id);

    expect(kyron.pollStates()).toEqual([
      { staleFailures: ["intro"] },
      { staleFailures: [], sawRendering: true },
      { staleFailures: [], sawRendering: true, staleWaits: 1 },
    ]);
  });

  it("tells the source whether a finished result would count yet", async () => {
    // Ignored: not yet seen rendering. Then seen in progress, and done counts.
    mocks.videoStatuses = [{ status: "done" }, { status: "pending" }, { status: "done" }];

    const kyron = fakeKyronSource(fixedPacket(), { video: true });
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });

    await runToCompletion(run.id);
    await approveRender(run.id, user);

    const finished = await runToCompletion(run.id);

    expect(kyron.resultCounts()).toEqual([false, false, true]);
    expect(finished.media).toMatchObject({ status: "checked" });
  });

  it("records when a waiting run's next check is due, so open pages can wait for it", async () => {
    fakeKyronSource(fixedPacket(), { video: true });

    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });

    // Steps that do not wait leave nothing due.
    expect((await runToCompletion(run.id)).nextStepAt).toBeNull();
    expect((await getRunDetail(run.id, user)).nextStepInMs).toBeNull();

    process.env.QA_VIDEO_POLL_MS = "30000";
    await approveRender(run.id, user);

    const before = Date.now();
    const requested = await processNextStep(run.id);

    expect(requested?.pendingSteps[0]).toMatchObject({ kind: "video_poll" });
    expect(requested?.nextStepAt).toBeGreaterThanOrEqual(before + 30_000);
    expect(Math.abs((requested?.nextStepAt ?? 0) - (requested?.lease?.expiresAt ?? 0))).toBeLessThan(50);
    // Nobody can take the run before then, and the page is told how long to wait.
    expect(await processNextStep(run.id)).toBeNull();
    expect((await getRunDetail(run.id, user)).nextStepInMs).toBeGreaterThan(29_000);

    // Once it is due, a check that leaves no wait clears it.
    process.env.QA_VIDEO_POLL_MS = "0";
    vi.useFakeTimers({ toFake: ["Date"] });

    try {
      vi.setSystemTime(Date.now() + 30_001);

      const checked = await processNextStep(run.id);

      expect(checked?.pendingSteps[0]).toMatchObject({ kind: "video_poll", attempt: 2 });
      expect(checked?.nextStepAt).toBeNull();
      expect((await getRunDetail(run.id, user)).nextStepInMs).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("tells the page which step is running and since when, keeping a render's clock across its checks", async () => {
    fakeKyronSource(fixedPacket(), { video: true });

    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });
    const started = await getRunDetail(run.id, user);

    expect(started.run.currentStep).toBe("snapshot");
    expect(started.run.busySince).toBeTruthy();
    expect(started.run.stageSince).toBeTruthy();

    // Waiting for the approval: nothing queued, so no step and no busy spell.
    await runToCompletion(run.id);
    const waiting = await getRunDetail(run.id, user);

    expect(waiting.run).toMatchObject({ stage: "awaiting_approval", currentStep: null, busySince: null });

    process.env.QA_VIDEO_POLL_MS = "0";
    vi.useFakeTimers({ toFake: ["Date"] });

    try {
      vi.setSystemTime(Date.parse("2026-12-07T10:00:00.000Z"));
      await approveRender(run.id, user);
      await processNextStep(run.id);

      const rendering = await getRunDetail(run.id, user);

      expect(rendering.run).toMatchObject({
        currentStep: "video_poll",
        stageMessage: "Waiting for video generation…",
        stageSince: "2026-12-07T10:00:00.000Z",
        busySince: "2026-12-07T10:00:00.000Z",
      });

      // A later render check keeps the same message, so the clock keeps running.
      vi.setSystemTime(Date.parse("2026-12-07T10:05:00.000Z"));
      await processNextStep(run.id);

      const later = await getRunDetail(run.id, user);

      expect(later.run.currentStep).toBe("video_poll");
      expect(later.run.stageSince).toBe("2026-12-07T10:00:00.000Z");
      expect(later.run.updatedAt).toBe("2026-12-07T10:05:00.000Z");
    } finally {
      vi.useRealTimers();
    }
  });

  it("retries an error that happens before the render request is sent, without counting a render", async () => {
    const kyron = fakeKyronSource(fixedPacket(), { video: true });
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });

    await runToCompletion(run.id);
    await approveRender(run.id, user);
    // The budget read fails once (a database hiccup), before anything reaches Kyron.
    mocks.budgetError = new Error("fetch failed");

    const finished = await runToCompletion(run.id);

    expect(kyron.attempts()).toBe(1);
    expect(finished.videoRequests).toBe(1);
    expect(finished.media).toMatchObject({ status: "checked" });
  });

  it("clears the request marker when Kyron refuses before taking the request", async () => {
    const kyron = fakeKyronSource(fixedPacket(), { video: true });
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });

    await runToCompletion(run.id);
    await approveRender(run.id, user);
    (mocks.kyronSource as { requestVideo: () => Promise<string> }).requestVideo = async () => {
      throw new KyronNotConnectedError();
    };

    const finished = await runToCompletion(run.id);

    expect(kyron.renders()).toBe(0);
    expect(finished.stage).toBe("blocked");
    expect(finished.videoRequestStartedAt ?? null).toBeNull();
    expect(finished.videoRequests ?? 0).toBe(0);
    // An approved check is not started again by itself, which would drop the
    // approval: the person chooses Run QA again once the admin connects Kyron.
    expect(finished.stopCause ?? null).toBeNull();
    expect(finished.stageMessage).toBe("QA stopped: Kyron is not connected. The admin connects Kyron on the Kyron page.");
    expect((await getRunDetail(run.id, user)).run.stopCause).toBeNull();
  });

  it("stops after a second try when a status check keeps failing for good", async () => {
    mocks.videoStatuses = [{ status: "pending" }, new Error("Kyron validate_lesson failed: bad input."), new Error("Kyron validate_lesson failed: bad input.")];

    const kyron = fakeKyronSource(fixedPacket(), { video: true });
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });

    await runToCompletion(run.id);
    await approveRender(run.id, user);

    const finished = await runToCompletion(run.id);

    expect(kyron.statusChecks()).toBe(3);
    expect(finished.media).toMatchObject({
      status: "failed",
      message: "The video check could not finish: Kyron validate_lesson failed: bad input.",
    });
    expect(finished.stageMessage).toContain("The video check could not finish");
  });

  it("does not send an interrupted re-render request again", async () => {
    const kyron = fakeKyronSource(fixedPacket(), { video: true });
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });

    await runToCompletion(run.id);
    await approveRender(run.id, user);
    await runToCompletion(run.id);
    // After the first render, a re-render request saved its marker, then the process died.
    await repository.updateRun(run.id, (current) => ({
      ...current,
      pendingSteps: [{ kind: "video_request" }],
      videoRequestStartedAt: "2026-11-11T12:00:00.000Z",
    }));

    const finished = await runToCompletion(run.id);

    expect(kyron.attempts()).toBe(1);
    expect(finished.videoRequests).toBe(2);
    expect(finished.events.some((event) => event.message.includes("interrupted earlier"))).toBe(true);
  });

  it("measures lengths and flags misfits without blocking or fixing them", async () => {
    // Normal (a 900-second lesson): the few-second intro video is far too short.
    fakeKyronSource({ ...fixedPacket(), lesson: { ...fixedPacket().lesson, durationSeconds: 900 } });

    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });
    const finished = await runToCompletion(run.id);
    const lengthFinding = finished.findings.find((finding) => finding.evaluator === "length");

    expect(finished.lengths).toMatchObject({ level: "normal", assets: [{ activityId: "intro", kind: "video" }] });
    expect(lengthFinding).toMatchObject({ severity: "minor", status: "open", proposedPatch: null });
    expect(finished.stage).toBe("awaiting_approval");
  });

  it("refuses an approval while the budget is spent, so no render goes unchecked", async () => {
    const kyron = fakeKyronSource(fixedPacket(), { video: true });
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });

    await runToCompletion(run.id);
    mocks.budgetProblem = "This course reached its model budget ($1.0000 of $1.00).";

    await expect(approveRender(run.id, user)).rejects.toThrow("No render was started");
    expect((await repository.getRun(run.id))?.renderApproval?.status).toBe("pending");
    expect(kyron.renders()).toBe(0);
  });

  it("approves again to render once rendering is turned on", async () => {
    const kyron = fakeKyronSource(fixedPacket());
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });

    await runToCompletion(run.id);
    await approveRender(run.id, user);
    await expect(approveRender(run.id, user)).rejects.toThrow("nothing can be rendered yet. Video rendering is turned off on this site (QA_KYRON_VIDEO).");

    (mocks.kyronSource as { supportsVideo: boolean }).supportsVideo = true;

    // Turning rendering on (it is on by default since Nov 13, 2026) starts
    // nothing by itself: the scheduler finds no work and Kyron is not asked.
    expect(await driveQaRunsUntil(Date.now() + 45_000)).toBe(0);
    expect(await runToCompletion(run.id)).toMatchObject({ pendingSteps: [], renderApproval: { status: "approved", renderingOff: true } });
    expect((await repository.getRun(run.id))?.videoRequests ?? 0).toBe(0);
    expect(kyron.renders()).toBe(0);
    expect((await getRunDetail(run.id, user)).videoRenderingOn).toBe(true);

    const again = await approveRender(run.id, user);

    expect(again.run.renderApproval).toMatchObject({ status: "approved", renderingOff: false });

    await runToCompletion(run.id);
    expect(kyron.renders()).toBe(1);
  });

  it("lets only the owner or the admin approve, and only the latest check", async () => {
    fakeKyronSource(fixedPacket(), { video: true });

    const lesson = await saveLesson("ws-1");
    const first = await startQaRun({ createdBy: "Tester", lesson, snapshot: null, source: "kyron_mcp", target: "lesson" });

    await runToCompletion(first.id);

    const staff = { id: "access-developer", name: "CPE Test", email: "d@example.com", role: "developer" as const };

    await expect(approveRender(first.id, staff)).rejects.toThrow("not found");

    const second = await startQaRun({ createdBy: "Tester", lesson, snapshot: null, source: "kyron_mcp", target: "lesson" });

    await runToCompletion(second.id);
    await expect(approveRender(first.id, user)).rejects.toThrow("newer QA check");
  });

  it("does not request a render again after an interrupted request", async () => {
    const kyron = fakeKyronSource(fixedPacket(), { video: true });
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });

    await runToCompletion(run.id);
    await approveRender(run.id, user);
    // The earlier attempt saved its marker and baseline, and then the process died.
    await repository.updateRun(run.id, (current) => ({
      ...current,
      videoRequestStartedAt: "2026-11-11T12:00:00.000Z",
      videoPollState: { staleFailures: ["intro"] },
    }));

    const finished = await runToCompletion(run.id);

    expect(kyron.attempts()).toBe(0);
    expect(kyron.pollStates()[0]).toEqual({ staleFailures: ["intro"] });
    expect(finished.videoRequests).toBe(1);
    expect(finished.events.some((event) => event.message.includes("interrupted earlier"))).toBe(true);
  });

  it("keeps checking an interrupted request's render even once the budget is spent", async () => {
    const kyron = fakeKyronSource(fixedPacket(), { video: true });
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });

    await runToCompletion(run.id);
    await approveRender(run.id, user);
    await repository.updateRun(run.id, (current) => ({ ...current, videoRequestStartedAt: "2026-11-11T12:00:00.000Z" }));
    // Another check of the course spent the budget while this one was down.
    mocks.budgetProblem = "This course reached its model budget ($1.0000 of $1.00).";

    const finished = await runToCompletion(run.id);

    expect(kyron.attempts()).toBe(0);
    expect(kyron.statusChecks()).toBeGreaterThan(0);
    // The render is counted, not reported as never requested.
    expect(finished.videoRequests).toBe(1);
    expect(finished.events.some((event) => event.message.includes("No render was requested"))).toBe(false);
  });

  it("retries a render request that failed before reaching Kyron, and pays once", async () => {
    const kyron = fakeKyronSource(fixedPacket(), { video: true });
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });
    const source = mocks.kyronSource as { requestVideo: (lesson: QaLesson) => Promise<string> };
    const send = source.requestVideo;
    let calls = 0;

    await runToCompletion(run.id);
    await approveRender(run.id, user);
    // The first try times out while connecting to Kyron.
    source.requestVideo = async (lesson) => {
      calls += 1;

      if (calls === 1) {
        throw new RenderNotSentError(new KyronMcpError("KYRON_MCP_UNAVAILABLE", "Kyron MCP timed out.", true));
      }

      return send(lesson);
    };

    const finished = await runToCompletion(run.id);

    expect(calls).toBe(2);
    expect(kyron.renders()).toBe(1);
    expect(finished.videoRequests).toBe(1);
    expect(finished.media).toMatchObject({ status: "checked" });
    expect(finished.events.some((event) => event.message.includes("before the render was requested"))).toBe(true);
  });

  it("holds a render Kyron would fail, sending nothing, and keeps the note of what it repaired", async () => {
    const kyron = fakeKyronSource(fixedPacket(), { video: true });
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });
    const blocker = `Scene 2 (Overview) in "Introduction" uses the layout "Picture and text", which this course's theme cannot draw, so Kyron would fail to render that video.`;
    const repaired = `Before rendering, QA repaired the template's closing page in "Conclusion" (Full Image layout, with its picture).`;
    const source = mocks.kyronSource as LessonContentSource;

    await runToCompletion(run.id);
    await approveRender(run.id, user);
    source.repairBeforeRender = async () => [{ level: "info", message: repaired }];
    source.renderBlockers = async () => [blocker];

    const finished = await runToCompletion(run.id);

    expect(kyron.attempts()).toBe(0);
    expect(finished.stage).toBe("blocked");
    expect(finished.stageMessage).toBe(`No render was requested. ${blocker}`);
    expect(finished.videoRequests ?? 0).toBe(0);
    expect(finished.videoRequestStartedAt ?? null).toBeNull();
    // Kyron changed before the render was held: the run says so.
    expect(finished.events.map((event) => event.message)).toContain(repaired);
  });

  it("repairs, then checks, then reads the render's starting state, noting the repair once", async () => {
    const kyron = fakeKyronSource(fixedPacket(), { video: true });
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });
    const order: string[] = [];
    const source = mocks.kyronSource as LessonContentSource;
    const repaired = `Before rendering, QA repaired the template's closing page in "Conclusion" (Full Image layout, with its picture).`;

    await runToCompletion(run.id);
    await approveRender(run.id, user);
    source.repairBeforeRender = async () => {
      order.push("repair");

      return [{ level: "info", message: repaired }];
    };
    source.renderBlockers = async () => {
      order.push("check");

      return [];
    };
    source.readVideoBaseline = async () => {
      order.push("baseline");

      return { staleFailures: [] };
    };

    const finished = await runToCompletion(run.id);

    expect(order).toEqual(["repair", "check", "baseline"]);
    expect(kyron.renders()).toBe(1);
    expect(finished.events.filter((event) => event.message === repaired)).toHaveLength(1);
  });

  it("tries again, as often as a render check, when Kyron could not be read before the render, and pays once", async () => {
    const kyron = fakeKyronSource(fixedPacket(), { video: true });
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });
    let calls = 0;

    await runToCompletion(run.id);
    await approveRender(run.id, user);
    // More hiccups in a row than other steps are given.
    (mocks.kyronSource as LessonContentSource).renderBlockers = async () => {
      calls += 1;

      if (calls <= 3) {
        throw new KyronMcpError("KYRON_MCP_UNAVAILABLE", "Kyron MCP timed out.", true);
      }

      return [];
    };

    const finished = await runToCompletion(run.id);

    expect(calls).toBe(4);
    expect(kyron.renders()).toBe(1);
    expect(finished.videoRequests).toBe(1);
    expect(finished.events.some((event) => event.message.includes("before the render was requested"))).toBe(true);
  });

  it("does not count an old error alone as the render being seen in progress", async () => {
    // Only waiting on an old error, then every video ready: still the old state?
    mocks.videoStatuses = [
      { status: "pending", inProgress: false },
      ...Array.from({ length: 12 }, () => ({ status: "done" as const })),
    ];

    const kyron = fakeKyronSource(fixedPacket(), { video: true });
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });

    await runToCompletion(run.id);
    await approveRender(run.id, user);

    const finished = await runToCompletion(run.id);

    expect(kyron.statusChecks()).toBe(10);
    expect(finished.media).toMatchObject({ status: "checked" });

    // Seen rendering after that: the result counts at once.
    mocks.videoStatuses = [{ status: "pending", inProgress: false }, { status: "pending" }, { status: "done" }];

    const again = fakeKyronSource(fixedPacket(), { video: true });
    const second = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-2"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });

    await runToCompletion(second.id);
    await approveRender(second.id, user);
    await runToCompletion(second.id);
    expect(again.statusChecks()).toBe(3);
  });

  it("stops model calls once the course reaches its budget", async () => {
    mocks.budgetProblem = "This course reached its model budget ($1.0000 of $1.00).";
    fakeKyronSource(lessonPacket);

    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });
    const finished = await runToCompletion(run.id);

    expect(finished.stage).toBe("blocked");
    expect(finished.stageMessage).toContain("model budget");
  });

  it("blocks instead of skipping checks when the token budget runs out", async () => {
    process.env.QA_RUN_TOKEN_BUDGET = "1";
    fakeKyronSource(lessonPacket);

    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });
    const finished = await runToCompletion(run.id);

    expect(finished.stage).toBe("blocked");
    expect(finished.stageMessage).toContain("token budget");
  });
});

describe("the course content the person checks before approving", () => {
  const startKyronRun = async () =>
    startQaRun({ createdBy: "Tester", lesson: await saveLesson("ws-1"), snapshot: null, source: "kyron_mcp", target: "lesson" });

  it("keeps the full course on the snapshot and serves it once QA asks for approval", async () => {
    const kyron = fakeKyronSource({ ...fixedPacket(), review: courseReview() });
    const run = await startKyronRun();

    expect(await getCourseReview(run.id, user)).toEqual({
      runId: run.id,
      snapshotId: null,
      checkedAt: null,
      review: null,
      changedAfterApproval: false,
    });

    const finished = await runToCompletion(run.id);
    const snapshot = await repository.getSnapshot(finished.renderApproval?.snapshotId ?? "");

    expect(snapshot).toMatchObject({ review: courseReview(), reviewHash: reviewFingerprint(courseReview()) });

    const reads = kyron.lessonReads();

    expect(await getCourseReview(run.id, user)).toEqual({
      runId: run.id,
      snapshotId: snapshot?.id,
      checkedAt: snapshot?.createdAt,
      review: courseReview(),
      changedAfterApproval: false,
    });
    // Served from the snapshot: Kyron is not read again.
    expect(kyron.lessonReads()).toBe(reads);
  });

  it("keeps the review out of the polled run detail, which says whether approving renders", async () => {
    fakeKyronSource({ ...fixedPacket(), review: courseReview() }, { video: true });

    const run = await startKyronRun();

    await runToCompletion(run.id);

    const detail = await getRunDetail(run.id, user);

    expect(detail.snapshot).not.toHaveProperty("review");
    expect(detail.snapshot?.reviewHash).toBe(reviewFingerprint(courseReview()));
    expect(detail.videoRenderingOn).toBe(true);
    expect(detail.run.videoRequests).toBe(0);

    (mocks.kyronSource as { supportsVideo: boolean }).supportsVideo = false;

    expect((await getRunDetail(run.id, user)).videoRenderingOn).toBe(false);
  });

  it("refuses an approval when the course changed in Kyron though QA's copy did not, and checks it again", async () => {
    const kyron = fakeKyronSource({ ...fixedPacket(), review: courseReview() }, { video: true });
    const run = await startKyronRun();

    await runToCompletion(run.id);

    const changed = courseReview();

    changed.presentation = [{ label: "Slide template", value: "Doodle" }];
    kyron.setReview(changed);

    await expect(approveRender(run.id, user)).rejects.toThrow("changed in Kyron");
    expect(kyron.renders()).toBe(0);
    expect((await repository.getRun(run.id))?.renderApproval?.status).toBe("pending");
    expect((await repository.getLatestWorkspaceRun("ws-1", "lesson"))?.id).not.toBe(run.id);
  });

  it("approves when only the pictures or Kyron's generation flags changed", async () => {
    const kyron = fakeKyronSource({ ...fixedPacket(), review: courseReview() }, { video: true });
    const run = await startKyronRun();

    await runToCompletion(run.id);

    const settled = courseReview();

    settled.activities[0].scenes[0].media = { hasPicture: false, generationFailed: true };
    kyron.setReview(settled);

    const approved = await approveRender(run.id, user);

    expect(approved.run.renderApproval).toMatchObject({ status: "approved", decidedBy: "Tester" });
    expect((await repository.getLatestWorkspaceRun("ws-1", "lesson"))?.id).toBe(run.id);
  });

  it("still approves a check from before the review was kept", async () => {
    const kyron = fakeKyronSource(fixedPacket(), { video: true });
    const run = await startKyronRun();
    const finished = await runToCompletion(run.id);

    expect((await repository.getSnapshot(finished.renderApproval?.snapshotId ?? ""))?.reviewHash).toBeUndefined();

    // Kyron's source gives a review from now on; QA's content hash decides.
    kyron.setReview(courseReview());

    const approved = await approveRender(run.id, user);

    expect(approved.run.renderApproval).toMatchObject({ status: "approved" });
  });

  it("fills in the review once for a check from before it was kept, when QA's content hash still matches", async () => {
    const kyron = fakeKyronSource(fixedPacket());
    const run = await startKyronRun();

    await runToCompletion(run.id);
    kyron.setReview(courseReview());

    const reads = kyron.lessonReads();
    const first = await getCourseReview(run.id, user);

    expect(first.review).toEqual(courseReview());
    expect(kyron.lessonReads()).toBe(reads + 1);
    // Logged as the person's course review read, not QA's.
    expect(kyron.reviewReads()).toBe(1);
    expect(await repository.getSnapshot(first.snapshotId ?? "")).toMatchObject({
      review: courseReview(),
      reviewHash: reviewFingerprint(courseReview()),
    });

    expect((await getCourseReview(run.id, user)).review).toEqual(courseReview());
    expect(kyron.lessonReads()).toBe(reads + 1);
  });

  it("shows no review for an older check when the course changed since, and reads Kyron for it only once", async () => {
    const kyron = fakeKyronSource(fixedPacket());
    const run = await startKyronRun();

    await runToCompletion(run.id);
    kyron.setReview(courseReview());
    kyron.setNarration("Someone edited this in Kyron after QA finished.");

    const reads = kyron.lessonReads();
    const response = await getCourseReview(run.id, user);

    expect(response.review).toBeNull();
    expect(response.snapshotId).not.toBeNull();
    expect((await repository.getSnapshot(response.snapshotId ?? ""))?.review).toBeUndefined();
    expect(kyron.lessonReads()).toBe(reads + 1);

    // Remembered on the snapshot: a later visit does not read the course again.
    expect((await getCourseReview(run.id, user)).review).toBeNull();
    expect(kyron.lessonReads()).toBe(reads + 1);
    // The server's own note, kept out of the polled run detail.
    expect((await getRunDetail(run.id, user)).snapshot).not.toHaveProperty("reviewUnavailable");
  });

  it("reads Kyron only once for an older check when Kyron gives no review copy", async () => {
    const kyron = fakeKyronSource(fixedPacket());
    const run = await startKyronRun();

    await runToCompletion(run.id);

    const reads = kyron.lessonReads();

    expect((await getCourseReview(run.id, user)).review).toBeNull();
    expect((await getCourseReview(run.id, user)).review).toBeNull();
    expect(kyron.lessonReads()).toBe(reads + 1);
  });

  it("tries again when the course could not be read for an older check", async () => {
    const kyron = fakeKyronSource(fixedPacket());
    const run = await startKyronRun();
    const finished = await runToCompletion(run.id);

    kyron.setReview(courseReview());
    kyron.failNextRead(new Error("Kyron did not answer."));

    await expect(getCourseReview(run.id, user)).rejects.toThrow("Kyron did not answer.");
    expect(await repository.getSnapshot(finished.renderApproval?.snapshotId ?? "")).not.toHaveProperty(
      "reviewUnavailable",
    );

    const reads = kyron.lessonReads();

    expect((await getCourseReview(run.id, user)).review).toEqual(courseReview());
    expect(kyron.lessonReads()).toBe(reads + 1);
  });

  it.each<[string, Partial<StoredQaRun>]>([
    ["QA moved on to a later check", { snapshotId: "a-later-snapshot" }],
    ["a render was requested", { videoJobId: "render-1" }],
    [
      "a video was rendered",
      {
        media: {
          fileName: "lesson.mp4",
          byteSize: 1,
          source: "kyron_mcp",
          status: "checked",
          transcript: null,
          message: null,
        },
      },
    ],
  ])("does not read Kyron to fill in an older check's review once %s", async (_case, change) => {
    const kyron = fakeKyronSource(fixedPacket());
    const run = await startKyronRun();

    await runToCompletion(run.id);
    kyron.setReview(courseReview());
    await repository.updateRun(run.id, (current) => ({ ...current, ...change }));

    const reads = kyron.lessonReads();
    const response = await getCourseReview(run.id, user);

    expect(response.review).toBeNull();
    expect(response.snapshotId).not.toBeNull();
    expect(kyron.lessonReads()).toBe(reads);
  });

  it("says when QA changed the course after it was approved", async () => {
    fakeKyronSource({ ...fixedPacket(), review: courseReview() });

    const run = await startKyronRun();

    await runToCompletion(run.id);
    await approveRender(run.id, user);

    expect((await getCourseReview(run.id, user)).changedAfterApproval).toBe(false);

    await repository.updateRun(run.id, (current) => ({ ...current, snapshotId: "a-later-snapshot" }));

    expect(await getCourseReview(run.id, user)).toMatchObject({ review: courseReview(), changedAfterApproval: true });
  });
});

// On Vercel a function is stopped after 300 s, without running any catch:
// the step's claim is never released and its lease runs out.
describe("QA's own fixes on a generated Kyron course", () => {
  const startKyronRun = async (workspaceId = "ws-1") =>
    startQaRun({ createdBy: "Tester", lesson: await saveLesson(workspaceId), snapshot: null, source: "kyron_mcp", target: "lesson" });
  const typoFinding = (run: { findings: QaFinding[] }) =>
    run.findings.find((finding) => finding.criterionId === "consistency.cross-field");

  it("fixes a minor finding itself, once, and asks no one for human checks", async () => {
    const kyron = fakeKyronSource(typoPacket());
    const finished = await runToCompletion((await startKyronRun()).id);
    const [revised] = await versionsOf(finished.lessonId);

    expect(finished.stage).toBe("awaiting_approval");
    expect(kyron.narration()).toBe("Overfitting is when the model memorizes noise.");
    expect(typoFinding(finished)).toMatchObject({ severity: "minor", status: "fixed", repairAttempts: 1 });
    expect(finished.usageByPurpose["qa.revision"]).toMatchObject({ calls: 1 });
    expect(finished.revisionRounds).toBe(1);
    expect(finished.humanChecks).toEqual([]);
    expect(revised).toMatchObject({
      author: "QA revision agent",
      changes: [{ activityId: "intro", fieldPath: "narration", after: "Overfitting is when the model memorizes noise." }],
    });
  });

  it("does not change a minor finding twice when its fix leaves it open", async () => {
    const kyron = fakeKyronSource(typoPacket("Overfitting is when teh model memorizes teh noise."));
    const finished = await runToCompletion((await startKyronRun()).id);

    expect(kyron.narration()).toBe("Overfitting is when the model memorizes teh noise.");
    expect(typoFinding(finished)).toMatchObject({
      status: "open",
      repairAttempts: 1,
      escalationReason: "QA changed this once and does not change a minor finding twice.",
    });
    expect(finished.usageByPurpose["qa.revision"]).toMatchObject({ calls: 1 });
    expect(finished.stage).toBe("awaiting_approval");
  });

  it("notes a minor finding QA cannot fix instead of escalating it", async () => {
    const kyron = fakeKyronSource(typoPacket("[stuck] Overfitting is when teh model memorizes noise."));
    const finished = await runToCompletion((await startKyronRun()).id);

    expect(typoFinding(finished)).toMatchObject({
      status: "open",
      proposalAttempted: true,
      repairAttempts: 0,
      escalationReason: "No automatic fix could be proposed.",
    });
    expect(finished.findings.some((finding) => finding.status === "escalated")).toBe(false);
    expect(finished.events.some((event) => event.message.startsWith("Left the minor finding"))).toBe(true);
    expect(kyron.narration()).toContain("teh model");
    expect(finished.stage).toBe("awaiting_approval");
  });

  it("leaves a minor fix the independent check undid as it is, with its note, and does not try again", async () => {
    mocks.verdict = "introduces_error";

    const kyron = fakeKyronSource(typoPacket());
    const finished = await runToCompletion((await startKyronRun()).id);

    expect(kyron.narration()).toBe("Overfitting is when teh model memorizes noise.");
    expect(typoFinding(finished)).toMatchObject({
      status: "open",
      repairAttempts: 1,
      escalationReason: expect.stringContaining("independent check rejected the last fix"),
    });
    expect(finished.usageByPurpose["qa.revision"]).toMatchObject({ calls: 1 });
    expect(finished.stage).toBe("awaiting_approval");
  });

  it("notes a minor finding when the revision round fails, and does not start it again", async () => {
    mocks.reviseError = "The revision model is busy.";

    const kyron = fakeKyronSource(typoPacket());
    const finished = await runToCompletion((await startKyronRun()).id);

    expect(typoFinding(finished)).toMatchObject({
      status: "open",
      proposalAttempted: true,
      repairAttempts: 0,
      escalationReason: expect.stringContaining("Not applied:"),
    });
    expect(finished.revisionRounds).toBe(1);
    expect(kyron.narration()).toContain("teh model");
    expect(finished.stage).toBe("awaiting_approval");
  });

  it("leaves length and scene-setup minors alone", async () => {
    mocks.realStructural = true;

    const packet = fixedPacket();
    const narration = "Training accuracy does not always improve unseen performance.";
    // A picture slide with its picture: a scene with nothing to say is minor.
    const setup = { layout: "image_left", hasImage: true, generationFailed: false };
    const scenes = [
      { id: "s1", part: "lecture_video", title: "Accuracy", onScreenText: null, narration, hasVideo: false, ...setup },
      { id: "s2", part: "lecture_video", title: "Empty", onScreenText: null, narration: null, hasVideo: false, ...setup },
    ];

    fakeKyronSource({
      ...packet,
      // Normal (900 seconds): the short video is far from its length target.
      lesson: { ...packet.lesson, durationSeconds: 900 },
      activities: [{ ...packet.activities[0], narration, scenes, readOnlyFields: ["narration", "onScreenText"] }],
    });

    const finished = await runToCompletion((await startKyronRun()).id);

    expect(finished.findings.find((finding) => finding.criterionId === "structure.scene-setup")).toMatchObject({
      severity: "minor",
      status: "open",
      proposalAttempted: false,
      repairAttempts: 0,
    });
    expect(finished.findings.find((finding) => finding.evaluator === "length")).toMatchObject({
      severity: "minor",
      status: "open",
      proposalAttempted: false,
      repairAttempts: 0,
    });
    expect(finished.usageByPurpose["qa.revision"]).toBeUndefined();
    expect(finished.stage).toBe("awaiting_approval");
  });

  it("fixes no minor finding once the course is approved", async () => {
    const kyron = fakeKyronSource(typoPacket());
    const run = await startKyronRun();

    await untilDecide(run.id);
    await repository.updateRun(run.id, (current) => ({
      ...current,
      renderApproval: {
        status: "approved",
        requestedAt: "2026-11-13T10:00:00.000Z",
        snapshotId: current.snapshotId,
        decidedBy: "Tester",
        decidedAt: "2026-11-13T10:05:00.000Z",
        rendersAllowed: 2,
        renderingOff: true,
      },
    }));

    const finished = await runToCompletion(run.id);

    expect(kyron.narration()).toContain("teh model");
    expect(typoFinding(finished)).toMatchObject({ status: "open", repairAttempts: 0, proposalAttempted: false });
    expect(finished.usageByPurpose["qa.revision"]).toBeUndefined();
  });

  it("fixes minor findings only in the first revision round", async () => {
    const kyron = fakeKyronSource(typoPacket());
    const run = await startKyronRun();

    await untilDecide(run.id);
    await repository.updateRun(run.id, (current) => ({ ...current, revisionRounds: 1 }));

    const finished = await runToCompletion(run.id);

    expect(kyron.narration()).toContain("teh model");
    expect(typoFinding(finished)).toMatchObject({ status: "open", repairAttempts: 0 });
    expect(finished.stage).toBe("awaiting_approval");
  });

  it("fixes at most 10 minor findings in a run", async () => {
    const packet = typoPacket();

    fakeKyronSource({
      ...packet,
      activities: Array.from({ length: 12 }, (_, index) => ({ ...packet.activities[0], id: `a${index + 1}` })),
    });

    const finished = await runToCompletion((await startKyronRun()).id);
    const typos = finished.findings.filter((finding) => finding.criterionId === "consistency.cross-field");

    expect(typos).toHaveLength(12);
    expect(typos.filter((finding) => finding.status === "fixed")).toHaveLength(10);
    expect(typos.filter((finding) => finding.status === "open" && finding.repairAttempts === 0)).toHaveLength(2);
    expect(finished.usageByPurpose["qa.revision"]).toMatchObject({ calls: 1 });
  });

  it("fixes no minor finding once the run used half its token budget", async () => {
    // The fidelity check alone uses 150 of 250 tokens.
    process.env.QA_RUN_TOKEN_BUDGET = "250";

    const kyron = fakeKyronSource(typoPacket());
    const finished = await runToCompletion((await startKyronRun()).id);

    expect(kyron.narration()).toContain("teh model");
    expect(typoFinding(finished)).toMatchObject({ status: "open", repairAttempts: 0 });
    expect(finished.usageByPurpose["qa.revision"]).toBeUndefined();
    expect(finished.stage).toBe("awaiting_approval");
  });

  it("fixes no minor finding once the course used half its model budget", async () => {
    mocks.budgetShare = 0.5;

    const kyron = fakeKyronSource(typoPacket());
    const finished = await runToCompletion((await startKyronRun()).id);

    expect(kyron.narration()).toContain("teh model");
    expect(typoFinding(finished)).toMatchObject({ status: "open", repairAttempts: 0, proposalAttempted: false });
    expect(finished.usageByPurpose["qa.revision"]).toBeUndefined();
    expect(finished.stage).toBe("awaiting_approval");
  });

  it("leaves minor findings out of a blocking fix once the course used half its model budget", async () => {
    mocks.budgetShare = 0.5;

    const kyron = fakeKyronSource(typoPacket("Increasing training accuracy always improves performance on teh unseen data."));
    const finished = await runToCompletion((await startKyronRun()).id);

    expect(kyron.narration()).toBe("Increasing training accuracy does not always improve performance on teh unseen data.");
    expect(finished.findings.find((finding) => finding.evaluator === "fidelity")).toMatchObject({ status: "fixed" });
    // Not part of the round, so it has no note about a fix that was not applied.
    expect(typoFinding(finished)).toMatchObject({ status: "open", repairAttempts: 0, escalationReason: null });
    expect(finished.events.some((event) => event.message.startsWith("Left the minor finding"))).toBe(false);
    expect(finished.usageByPurpose["qa.revision"]).toMatchObject({ calls: 1 });
    expect(finished.stage).toBe("awaiting_approval");
  });

  it("asks for the course check, not blocked, when the course budget runs out before a minor fix is checked", async () => {
    const budget = "This course reached its model budget ($1.0000 of $1.00).";
    const kyron = fakeKyronSource(typoPacket());
    const run = await startKyronRun();

    await untilStep(run.id, "verify");
    mocks.budgetProblem = budget;

    const finished = await runToCompletion(run.id);

    // The fix was written to Kyron; the independent check and re-check did not run.
    expect(kyron.narration()).toBe("Overfitting is when the model memorizes noise.");
    expect(finished.stage).toBe("awaiting_approval");
    expect(finished.renderApproval).toMatchObject({ status: "pending", snapshotId: finished.snapshotId });
    expect(typoFinding(finished)).toMatchObject({
      status: "open",
      proposalAttempted: true,
      repairAttempts: 1,
      proposedPatch: null,
      escalationReason: `Applied, but not re-checked: ${budget}`,
    });
    expect(finished.usageByPurpose["qa.verify"]).toBeUndefined();
    expect(finished).toMatchObject({ unverifiedChanges: [], patchedFields: [], revisionRounds: 1 });
    expect(finished.events).toContainEqual(expect.objectContaining({ level: "warn", message: `Stopped QA's fixes: ${budget}` }));
  });

  it("asks for the course check when the run's token budget runs out while a minor fix is re-checked", async () => {
    // 150 tokens at the decide step (under half), 400 once the fidelity re-check ran.
    process.env.QA_RUN_TOKEN_BUDGET = "350";

    const kyron = fakeKyronSource(typoPacket());
    const finished = await runToCompletion((await startKyronRun()).id);

    expect(kyron.narration()).toBe("Overfitting is when the model memorizes noise.");
    expect(finished.stage).toBe("awaiting_approval");
    expect(finished.renderApproval).toMatchObject({ status: "pending" });
    expect(typoFinding(finished)).toMatchObject({
      status: "open",
      repairAttempts: 1,
      escalationReason: expect.stringMatching(/^Applied, but not re-checked: The run reached its token budget/),
    });
  });

  it("does not loop when the course budget runs out before a minor fix is written", async () => {
    const budget = "This course reached its model budget ($1.0000 of $1.00).";
    const packet = typoPacket();
    const kyron = fakeKyronSource({
      ...packet,
      activities: Array.from({ length: 12 }, (_, index) => ({ ...packet.activities[0], id: `a${index + 1}` })),
    });
    const run = await startKyronRun();

    await untilStep(run.id, "revise");
    // The budget stays spent, so any later revision round would stop here again.
    mocks.budgetProblem = budget;

    const kinds = await stepKindsToCompletion(run.id);
    const finished = (await repository.getRun(run.id))!;
    const typos = finished.findings.filter((finding) => finding.criterionId === "consistency.cross-field");

    // The stopped revise, then one decide that asks for the course check.
    expect(kinds).toEqual(["revise", "decide", "finalize"]);
    expect(finished.stage).toBe("awaiting_approval");
    expect(finished.renderApproval).toMatchObject({ status: "pending" });
    expect(finished.revisionRounds).toBe(1);
    expect(finished.events.filter((event) => event.message.startsWith("Stopped QA's fixes"))).toHaveLength(1);
    expect(kyron.narration()).toContain("teh model");
    expect(finished.usageByPurpose["qa.revision"]).toBeUndefined();
    // The round took on 10 of them; the other two were never part of it.
    expect(
      typos.filter((finding) => finding.proposalAttempted && finding.escalationReason === `Not applied: ${budget}`),
    ).toHaveLength(10);
    expect(typos.filter((finding) => !finding.proposalAttempted && finding.escalationReason === null)).toHaveLength(2);
    expect(typos.every((finding) => finding.status === "open" && finding.repairAttempts === 0)).toBe(true);
  });

  it("still blocks when the budget runs out while a blocking finding is open", async () => {
    const budget = "This course reached its model budget ($1.0000 of $1.00).";

    fakeKyronSource(typoPacket("Increasing training accuracy always improves performance on teh unseen data."));

    const run = await startKyronRun();

    await untilStep(run.id, "verify");
    mocks.budgetProblem = budget;

    const finished = await runToCompletion(run.id);

    expect(finished.stage).toBe("blocked");
    expect(finished.stageMessage).toBe(budget);
    expect(finished.renderApproval).toBeNull();
    expect(finished.events.some((event) => event.message.startsWith("Stopped QA's fixes"))).toBe(false);
  });

  it("still blocks when the budget runs out during the re-checks of a blocking fix", async () => {
    const budget = "This course reached its model budget ($1.0000 of $1.00).";
    const kyron = fakeKyronSource(lessonPacket);
    const run = await startKyronRun();

    // The fidelity re-check already marked the major finding fixed.
    await untilRecheck(run.id, "consistency");
    expect(firstFinding((await repository.getRun(run.id))!)).toMatchObject({ status: "fixed", repairAttempts: 1 });
    mocks.budgetProblem = budget;

    const finished = await runToCompletion(run.id);

    expect(kyron.narration()).toContain("does not always improve");
    expect(finished.stage).toBe("blocked");
    expect(finished.stageMessage).toBe(budget);
    expect(finished.renderApproval).toBeNull();
    expect(finished.events.some((event) => event.message.startsWith("Stopped QA's fixes"))).toBe(false);
  });

  it("keeps decide's note on a minor fix its re-check already reported again", async () => {
    const budget = "This course reached its model budget ($1.0000 of $1.00).";

    fakeKyronSource(typoPacket("Overfitting is when teh model memorizes teh noise."));

    const run = await startKyronRun();
    const written = typoFinding(await untilStep(run.id, "verify"));

    expect(written?.proposedPatch).not.toBeNull();
    // The consistency re-check reported it again on the changed course. Its
    // patch stays when the quoted text did not change; that case is set here.
    await untilRecheck(run.id, "alignment");
    await repository.updateRun(run.id, (current) => ({
      ...current,
      findings: current.findings.map((finding) =>
        finding.id === written?.id ? { ...finding, proposedPatch: written.proposedPatch } : finding,
      ),
    }));
    expect(typoFinding((await repository.getRun(run.id))!)?.snapshotId).toBe((await repository.getRun(run.id))!.snapshotId);
    mocks.budgetProblem = budget;

    const finished = await runToCompletion(run.id);

    expect(finished.stage).toBe("awaiting_approval");
    expect(typoFinding(finished)).toMatchObject({
      status: "open",
      repairAttempts: 1,
      escalationReason: "QA changed this once and does not change a minor finding twice.",
    });
  });

  it("leaves a minor the course budget kept out of a failed revision round untouched", async () => {
    mocks.budgetShare = 0.6;
    mocks.reviseError = "The revision model is busy.";

    fakeKyronSource(typoPacket("Increasing training accuracy always improves performance on teh unseen data."));

    const finished = await runToCompletion((await startKyronRun()).id);

    expect(finished.findings.find((finding) => finding.evaluator === "fidelity")).toMatchObject({
      status: "escalated",
      escalationReason: expect.stringContaining("Automatic revision failed"),
    });
    expect(typoFinding(finished)).toMatchObject({ status: "open", proposalAttempted: false, escalationReason: null });
    expect(finished.revisionRounds).toBe(1);
  });

  it("stops retrying blocking findings after four revision rounds", async () => {
    const kyron = fakeKyronSource(lessonPacket);
    const run = await startKyronRun();

    await untilDecide(run.id);
    await repository.updateRun(run.id, (current) => ({ ...current, revisionRounds: 4 }));

    const finished = await runToCompletion(run.id);

    expect(kyron.narration()).toContain("always improves");
    expect(firstFinding(finished)).toMatchObject({
      status: "escalated",
      repairAttempts: 0,
      escalationReason: "Still open after 4 revision rounds, so QA stopped retrying.",
    });
    expect(finished.usageByPurpose["qa.revision"]).toBeUndefined();
    expect(
      finished.events.some((event) => event.message.includes("not fixed by QA: QA stops retrying after 4 revision rounds")),
    ).toBe(true);
    expect(finished.stage).toBe("awaiting_approval");
  });

  it("does not cap the revision rounds of a course setup", async () => {
    const setup = fakeSetupSource({ learningObjective: "Understand overfitting." });
    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "workspace_setup",
      target: "course_setup",
    });

    await untilDecide(run.id);
    await repository.updateRun(run.id, (current) => ({ ...current, revisionRounds: 4 }));

    const finished = await runToCompletion(run.id);

    expect(finished.stage).toBe("passed");
    expect(firstFinding(finished)).toMatchObject({ status: "fixed" });
    expect(setup.current().learningObjective).toBe("Explain how training and test accuracy reveal overfitting.");
  });

  it("ends a rendered course with a finding QA could not fix as passed, pointing to the QA record", async () => {
    mocks.verdict = "introduces_error";
    mocks.transcripts = ["Increasing training accuracy always improves performance on unseen data."];

    const kyron = fakeKyronSource(lessonPacket, { video: true });
    const run = await startKyronRun();
    const reviewed = await runToCompletion(run.id);

    expect(reviewed.stage).toBe("awaiting_approval");
    expect(firstFinding(reviewed)).toMatchObject({ status: "escalated" });
    expect(reviewed.events.some((event) => event.message.includes("finding(s) not fixed by QA after 2 fix attempts"))).toBe(true);

    await approveRender(run.id, user);

    const finished = await runToCompletion(run.id);

    expect(kyron.renders()).toBe(1);
    expect(finished.stage).toBe("passed");
    expect(finished.stageMessage).toBe(
      "Script and video narration checks passed. QA could not fix 1 finding(s); see the QA record.",
    );
    expect(finished.humanChecks).toEqual([]);
  });

  it("lets an admin waive what QA could not fix, never accept a change, and queues no escalation for it", async () => {
    mocks.verdict = "introduces_error";
    fakeKyronSource(lessonPacket);

    const lessonRun = await runToCompletion((await startKyronRun()).id);
    const finding = firstFinding(lessonRun);

    expect(finding.status).toBe("escalated");

    // A course setup's escalations are still queued for a decision.
    mocks.verdict = "resolves";
    fakeSetupSource({ learningObjective: "Explain overfitting.", description: "UNFIXABLE" });

    const setupRun = await runToCompletion(
      (
        await startQaRun({
          createdBy: "Tester",
          lesson: await saveLesson("ws-2"),
          snapshot: null,
          source: "workspace_setup",
          target: "course_setup",
        })
      ).id,
    );

    expect(setupRun.stage).toBe("escalated");
    expect((await listEscalations()).map((escalation) => escalation.runId)).toEqual([setupRun.id]);
    expect((await getQaMetrics(user)).domains.find((domain) => domain.domain === "cpe")?.pendingEscalations).toBe(1);

    await expect(
      decideFinding(lessonRun.id, finding.id, { outcome: "accepted", reason: "" }, user),
    ).rejects.toBeInstanceOf(QaValidationError);

    const waived = await decideFinding(lessonRun.id, finding.id, { outcome: "waived", reason: "Fine as it is." }, user);

    expect(waived.run.findings.find((candidate) => candidate.id === finding.id)).toMatchObject({ status: "waived" });
  });

  it("queues a pasted lesson's escalation for a person, who can still accept its change", async () => {
    // A generated course's finding QA could not fix is not queued.
    mocks.verdict = "introduces_error";
    fakeKyronSource(lessonPacket);

    const kyronRun = await runToCompletion((await startKyronRun()).id);

    expect(firstFinding(kyronRun).status).toBe("escalated");

    mocks.verdict = "resolves";

    const lesson = await saveLesson("ws-2");
    const snapshot = await repository.saveSnapshot(
      buildSnapshot({ createdBy: "Tester", lessonId: lesson.id, packet: lessonPacket, source: "manual" }),
    );
    const pastedRun = await runToCompletion(
      (await startQaRun({ createdBy: "Tester", lesson, snapshot, source: "manual", target: "lesson" })).id,
    );
    const finding = firstFinding(pastedRun);

    // The pasted lesson's finding ends escalated, waiting on a person.
    await repository.updateRun(pastedRun.id, (current) => ({
      ...current,
      stage: "escalated",
      findings: current.findings.map((candidate) =>
        candidate.id === finding.id ? { ...candidate, status: "escalated", escalationReason: "Needs a person." } : candidate,
      ),
    }));

    expect((await listEscalations()).map((escalation) => escalation.runId)).toEqual([pastedRun.id]);
    expect((await getQaMetrics(user)).domains.find((domain) => domain.domain === "cpe")?.pendingEscalations).toBe(1);

    const decided = await decideFinding(pastedRun.id, finding.id, { outcome: "accepted", reason: "" }, user);

    expect(decided.run.findings.find((candidate) => candidate.id === finding.id)).toMatchObject({
      status: "accepted",
      decision: { outcome: "accepted" },
    });
    await expect(
      decideFinding(kyronRun.id, firstFinding(kyronRun).id, { outcome: "accepted", reason: "" }, user),
    ).rejects.toBeInstanceOf(QaValidationError);
  });
});

describe("a revision round stopped by a failed write", () => {
  const FIXED = "Overfitting is when the model memorizes noise.";
  const TYPO = "Overfitting is when teh model memorizes noise.";
  const WRONG = "Increasing training accuracy always improves performance on unseen data.";
  // What the Kyron client throws once Kyron still says "too many requests"
  // after its own retries.
  const throttled = () => new KyronMcpError("KYRON_MCP_UNAVAILABLE", "Kyron MCP returned HTTP 429.", true);
  const startKyronRun = async () =>
    startQaRun({ createdBy: "Tester", lesson: await saveLesson("ws-1"), snapshot: null, source: "kyron_mcp", target: "lesson" });
  // One activity per narration, a1, a2, ...
  const course = (narrations: string[]): LessonPacket => {
    const packet = fixedPacket();

    return {
      ...packet,
      activities: narrations.map((narration, index) => ({ ...packet.activities[0], id: `a${index + 1}`, narration })),
    };
  };
  const findingIn = (run: { findings: QaFinding[] }, activityId: string) =>
    run.findings.find((finding) => finding.activityId === activityId && finding.evaluator !== "length");
  const hasEvent = (run: StoredQaRun, message: string) => run.events.some((event) => event.message === message);

  // Steps through a run until a step attempt has failed.
  async function untilFailedAttempt(runId: string) {
    for (let step = 0; step < 30; step += 1) {
      const run = await repository.getRun(runId);

      if (run && run.stepFailures > 0) {
        return run;
      }

      await processNextStep(runId);
    }

    throw new Error("No step attempt failed.");
  }

  it("keeps and checks what was written before Kyron said too many requests, then writes the rest", async () => {
    const ids = ["a1", "a2", "a3", "a4"];
    const kyron = fakeKyronSource(course([TYPO, TYPO, TYPO, TYPO]), { writeErrors: [null, null, throttled()] });
    const run = await startKyronRun();
    const stopped = await untilFailedAttempt(run.id);
    const stoppedSnapshot = await repository.getSnapshot(stopped.snapshotId ?? "");

    // The two changes written are recorded and wait for the independent
    // check; QA's copy of the course matches Kyron; the rest wait for the retry.
    expect(stopped.pendingSteps[0]).toEqual({ kind: "revise" });
    expect(stopped.unverifiedChanges?.map((change) => change.activityId)).toEqual(["a1", "a2"]);
    expect(stopped.patchedFields).toEqual([
      { activityId: "a1", fieldPath: "narration" },
      { activityId: "a2", fieldPath: "narration" },
    ]);
    expect(stoppedSnapshot?.activities.map((activity) => activity.narration)).toEqual(ids.map(kyron.narrationOf));
    expect(findingIn(stopped, "a1")).toMatchObject({ status: "open", repairAttempts: 1, escalationReason: null });
    expect(findingIn(stopped, "a3")).toMatchObject({
      status: "open",
      repairAttempts: 0,
      proposalAttempted: false,
      escalationReason: null,
    });
    expect(hasEvent(stopped, "2 change(s) not written: Kyron refused the change: too many requests; QA will try again.")).toBe(true);
    expect(stopped.usageByPurpose["qa.revision"]).toMatchObject({ calls: 1 });
    expect(stopped.revisionRounds ?? 0).toBe(0);

    const finished = await runToCompletion(run.id);
    const [rest, kept, generated] = await versionsOf(finished.lessonId);

    expect(ids.map(kyron.narrationOf)).toEqual([FIXED, FIXED, FIXED, FIXED]);
    expect(ids.map((id) => findingIn(finished, id))).toEqual(
      ids.map(() => expect.objectContaining({ status: "fixed", repairAttempts: 1, escalationReason: null })),
    );
    expect(generated).toMatchObject({ author: "Kyron generation" });
    expect(kept).toMatchObject({ author: "QA revision agent", status: "applied" });
    expect(kept.changes.map((change) => change.activityId)).toEqual(["a1", "a2"]);
    expect(rest).toMatchObject({ author: "QA revision agent", parentVersionId: kept.id });
    expect(rest.changes.map((change) => change.activityId)).toEqual(["a3", "a4"]);
    // All four changes are checked independently once, then re-checked.
    expect(finished.usageByPurpose["qa.verify"]).toMatchObject({ calls: 1 });
    expect(finished.events.some((event) => event.message.startsWith("QA verifier: 4 resolves"))).toBe(true);
    expect(hasEvent(finished, "Re-checking what 4 change(s) affect.")).toBe(true);
    expect(finished.usageByPurpose["qa.revision"]).toMatchObject({ calls: 2 });
    expect(finished.revisionRounds).toBe(1);
    expect(finished.stage).toBe("awaiting_approval");
    expect(finished.renderApproval).toMatchObject({ status: "pending", snapshotId: finished.snapshotId });
  });

  it("notes only the changes Kyron kept refusing, and still checks the ones it wrote", async () => {
    const ids = ["a1", "a2", "a3"];
    // Two blocking findings (a1, a2) are fixed first, then the typo (a3).
    const kyron = fakeKyronSource(course([WRONG, WRONG, TYPO]), { writeErrors: [null, throttled(), throttled()] });
    const finished = await runToCompletion((await startKyronRun()).id);
    const approvedCopy = await repository.getSnapshot(finished.renderApproval?.snapshotId ?? "");
    const revisions = (await versionsOf(finished.lessonId)).filter((version) => version.author === "QA revision agent");

    expect(kyron.narrationOf("a1")).toContain("does not always improve");
    expect(kyron.narrationOf("a2")).toBe(WRONG);
    expect(kyron.narrationOf("a3")).toBe(TYPO);
    expect(findingIn(finished, "a1")).toMatchObject({ severity: "major", status: "fixed", repairAttempts: 1, escalationReason: null });
    expect(findingIn(finished, "a2")).toMatchObject({
      severity: "major",
      status: "escalated",
      repairAttempts: 0,
      escalationReason: "Automatic revision failed: Kyron refused the change: too many requests.",
    });
    expect(findingIn(finished, "a3")).toMatchObject({
      severity: "minor",
      status: "open",
      repairAttempts: 0,
      proposalAttempted: true,
      escalationReason: "Not applied: Kyron refused the change: too many requests.",
    });
    expect(revisions).toHaveLength(1);
    expect(revisions[0].changes.map((change) => change.activityId)).toEqual(["a1"]);
    expect(finished.events.some((event) => event.message.startsWith("QA verifier: 1 resolves"))).toBe(true);
    expect(hasEvent(finished, "Re-checking what 1 change(s) affect.")).toBe(true);
    expect(hasEvent(finished, "Revision failed: Kyron refused the change: too many requests.")).toBe(true);
    // Both attempts' revision agent calls count.
    expect(finished.usageByPurpose["qa.revision"]).toMatchObject({ calls: 2 });
    expect(finished.revisionRounds).toBe(1);
    // The person is asked to approve the course as Kyron has it.
    expect(finished.stage).toBe("awaiting_approval");
    expect(finished.renderApproval).toMatchObject({ status: "pending", snapshotId: finished.snapshotId });
    expect(approvedCopy?.activities.map((activity) => activity.narration)).toEqual(ids.map(kyron.narrationOf));
  });

  it("tries again when the first write fails, counting the revision agent's tokens", async () => {
    const kyron = fakeKyronSource(course([TYPO, TYPO]), {
      writeErrors: [new ContentConflictError("The Kyron lesson changed since it was checked, so the fix was not applied.")],
    });
    const run = await startKyronRun();
    const stopped = await untilFailedAttempt(run.id);

    expect(stopped.unverifiedChanges ?? []).toEqual([]);
    expect(stopped.usageByPurpose["qa.revision"]).toMatchObject({ calls: 1 });
    expect(
      hasEvent(stopped, "2 change(s) not written: The Kyron lesson changed since it was checked, so the fix was not applied; QA will try again."),
    ).toBe(true);

    const finished = await runToCompletion(run.id);

    expect([kyron.narrationOf("a1"), kyron.narrationOf("a2")]).toEqual([FIXED, FIXED]);
    expect(finished.usageByPurpose["qa.revision"]).toMatchObject({ calls: 2 });
    expect((await versionsOf(finished.lessonId)).map((version) => version.author)).toEqual([
      "QA revision agent",
      "Kyron generation",
    ]);
    expect(finished.stage).toBe("awaiting_approval");
  });

  it("still sends the course to the person's check when the Kyron sign-in lapses during QA's own minor fixes", async () => {
    fakeKyronSource(course([TYPO, TYPO]), { writeErrors: [new KyronNotConnectedError()] });

    const finished = await runToCompletion((await startKyronRun()).id);

    // Not stopped and marked for a restart: the minor fixes were QA's own.
    expect(finished.stage).toBe("awaiting_approval");
    expect(finished.stopCause ?? null).toBeNull();
    expect(finished.findings.some((finding) => finding.escalationReason?.startsWith("Not applied: Kyron is not connected"))).toBe(true);
  });

  it("stops instead of asking for approval when the course cannot be read back after QA wrote to it", async () => {
    const kyron = fakeKyronSource(course([TYPO, TYPO]));
    const run = await startKyronRun();

    await untilStep(run.id, "revise");
    kyron.failNextRead(new Error("Kyron did not answer."));

    const finished = await runToCompletion(run.id);

    expect([kyron.narrationOf("a1"), kyron.narrationOf("a2")]).toEqual([FIXED, FIXED]);
    expect(finished.stage).toBe("blocked");
    expect(finished.stageMessage).toBe(
      "QA wrote 2 change(s) to Kyron (narration in a1, narration in a2) but could not read the course back (Kyron did not answer). Run QA again so it checks the course as Kyron has it now.",
    );
    expect(finished.renderApproval ?? null).toBeNull();
    expect(finished.usageByPurpose["qa.revision"]).toMatchObject({ calls: 1 });
  });
});

describe("steps whose attempt never finished", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function stopAttempt(runId: string) {
    expect(await repository.claimRun(runId)).not.toBeNull();
    vi.setSystemTime(Date.now() + 300_001);
  }

  async function lessonRun() {
    return startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });
  }

  async function approvedRender(kyron: ReturnType<typeof fakeKyronSource>) {
    const run = await lessonRun();

    await runToCompletion(run.id);
    await approveRender(run.id, user);
    expect(kyron.attempts()).toBe(0);

    return run;
  }

  it("counts a stopped step as a failure, tries it once more, then stops the run", async () => {
    fakeKyronSource(fixedPacket());
    const run = await lessonRun();

    await stopAttempt(run.id);
    const retried = await processNextStep(run.id);

    expect(retried?.pendingSteps[0]).toEqual({ kind: "snapshot" });
    expect(retried?.claimsWithoutRelease).toBe(0);
    expect(retried?.events.at(-1)?.message).toContain("did not finish within 5 minutes");

    await stopAttempt(run.id);
    const stopped = await processNextStep(run.id);

    expect(stopped?.stage).toBe("blocked");
    expect(stopped?.stageMessage).toContain("did not finish within 5 minutes");
  });

  it("marks a check stopped twice as not tested and goes on", async () => {
    fakeKyronSource(fixedPacket());
    const run = await lessonRun();
    const check = (await processNextStep(run.id))?.pendingSteps[0];

    expect(check?.kind).toBe("check");

    await stopAttempt(run.id);
    await processNextStep(run.id);
    await stopAttempt(run.id);

    const after = await processNextStep(run.id);

    expect(after?.pendingSteps[0]).not.toEqual(check);
    expect(after?.events.at(-1)?.message).toMatch(/could not run: The step did not finish within 5 minutes/);
  });

  it("keeps checking a paid render through stopped checks, up to six tries", async () => {
    const kyron = fakeKyronSource(fixedPacket(), { video: true });
    const run = await approvedRender(kyron);

    expect((await processNextStep(run.id))?.pendingSteps[0]).toMatchObject({ kind: "video_poll" });

    for (let stopped = 1; stopped <= 5; stopped += 1) {
      await stopAttempt(run.id);
      expect((await processNextStep(run.id))?.pendingSteps[0]).toMatchObject({ kind: "video_poll" });
    }

    await stopAttempt(run.id);

    const ended = await processNextStep(run.id);

    expect(ended?.media).toMatchObject({
      status: "failed",
      message: expect.stringContaining("did not finish within 5 minutes"),
    });
    // Whether Kyron finished is not known: the page shows what Kyron has.
    expect(ended?.renderOutcome).toMatchObject({ status: "unfinished", render: 1 });
    expect(kyron.renders()).toBe(1);
  });

  it("keeps a render Kyron finished as done when only its captions cannot be read", async () => {
    const kyron = fakeKyronSource(fixedPacket(), {
      video: true,
      captionErrors: [new Error("Caption file refused (HTTP 403)."), new Error("Caption file refused (HTTP 403).")],
    });
    const run = await approvedRender(kyron);
    const finished = await runToCompletion(run.id);

    expect(kyron.captionReads()).toBe(2);
    expect(finished.media).toMatchObject({ status: "failed", message: expect.stringContaining("HTTP 403") });
    // The videos are shown: Kyron rendered them; only QA's narration check failed.
    expect(finished.renderOutcome).toMatchObject({ status: "done", render: 1 });
  });

  it("records an unfinished render when the Kyron sign-in stops its check, so its videos show once Kyron is back", async () => {
    mocks.videoStatuses = [
      { status: "pending" },
      new KyronMcpError("KYRON_MCP_NOT_CONNECTED", "The Kyron sign-in expired. Connect Kyron again."),
    ];

    const kyron = fakeKyronSource(fixedPacket(), { video: true });
    const run = await approvedRender(kyron);
    const finished = await runToCompletion(run.id);

    expect(finished.stage).toBe("blocked");
    expect(finished.renderOutcome).toMatchObject({ status: "unfinished", render: 1 });
    expect(kyron.renders()).toBe(1);
  });

  it("never sends a render request again once Kyron may have it", async () => {
    const kyron = fakeKyronSource(fixedPacket(), { video: true });
    const run = await approvedRender(kyron);

    // Stopped after the request marker was saved.
    await repository.updateRun(run.id, (current) => ({ ...current, videoRequestStartedAt: new Date().toISOString() }));
    await stopAttempt(run.id);

    const resumed = await processNextStep(run.id);

    expect(kyron.attempts()).toBe(0);
    expect(resumed?.pendingSteps[0]).toMatchObject({ kind: "video_poll" });
    expect(resumed?.videoRequests).toBe(1);
  });

  it("keeps the request marker when picking up an earlier request fails, so no second render is sent", async () => {
    const kyron = fakeKyronSource(fixedPacket(), { video: true });
    const run = await approvedRender(kyron);

    await repository.updateRun(run.id, (current) => ({ ...current, videoRequestStartedAt: new Date().toISOString() }));
    await stopAttempt(run.id);

    // A passing database error while the resumed attempt starts.
    const getLesson = vi.spyOn(repository, "getLesson").mockRejectedValueOnce(new Error("fetch failed"));
    const retried = await processNextStep(run.id);

    getLesson.mockRestore();

    expect(retried?.videoRequestStartedAt).toBeTruthy();
    expect(retried?.events.at(-1)?.message).toContain("picking up the earlier render request");
    expect((await processNextStep(run.id))?.pendingSteps[0]).toMatchObject({ kind: "video_poll" });
    expect(kyron.attempts()).toBe(0);
  });

  it("counts a render request stopped before anything was sent, then sends it once", async () => {
    const kyron = fakeKyronSource(fixedPacket(), { video: true });
    const run = await approvedRender(kyron);

    await stopAttempt(run.id);

    const retried = await processNextStep(run.id);

    expect(kyron.attempts()).toBe(0);
    expect(retried?.pendingSteps[0]).toEqual({ kind: "video_request" });
    expect(retried?.events.at(-1)?.message).toContain("before the render was requested");

    await processNextStep(run.id);

    expect(kyron.attempts()).toBe(1);
  });

  it("waits before trying a failed step again", async () => {
    process.env.QA_STEP_RETRY_MS = "30000";
    fakeKyronSource(fixedPacket());

    const run = await lessonRun();

    await stopAttempt(run.id);

    expect((await processNextStep(run.id))?.nextStepAt).toBe(Date.now() + 30_000);
    expect(await processNextStep(run.id)).toBeNull();
  });
});

describe("the scheduler tick", () => {
  it("keeps advancing runs until nothing is left or its window closes", async () => {
    fakeKyronSource(fixedPacket());

    const run = await startQaRun({
      createdBy: "Tester",
      lesson: await saveLesson("ws-1"),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });

    // The window is already over: one round only.
    expect(await driveQaRunsUntil(Date.now() - 1)).toBe(1);
    expect((await repository.getRun(run.id))?.pendingSteps.length).toBeGreaterThan(0);

    expect(await driveQaRunsUntil(Date.now() + 45_000)).toBeGreaterThan(1);
    expect((await repository.getRun(run.id))?.pendingSteps).toEqual([]);
  });
});

// The lesson as Kyron returns it: narration lives in scenes.
function scenePacket(): LessonPacket {
  const scenes = [
    { id: "s1", part: "lecture_video", title: "Overfitting", onScreenText: null, narration: "Overfitting means memorizing noise.", hasVideo: false },
    { id: "s2", part: "lecture_video", title: "Accuracy", onScreenText: null, narration: "Increasing training accuracy always improves performance on unseen data.", hasVideo: false },
  ];

  return {
    ...lessonPacket,
    activities: [{
      ...lessonPacket.activities[0],
      narration: scenes.map((scene) => scene.narration).join("\n\n"),
      scenes,
      readOnlyFields: ["narration", "onScreenText"],
    }],
  };
}

function fixedPacket(): LessonPacket {
  return {
    ...lessonPacket,
    activities: [{ ...lessonPacket.activities[0], narration: "Training accuracy does not always improve unseen performance." }],
  };
}

// A lesson whose only problem is a minor typo ("teh"), which the fake
// consistency check flags and the fake revision agent fixes once.
function typoPacket(narration = "Overfitting is when teh model memorizes noise."): LessonPacket {
  return { ...fixedPacket(), activities: [{ ...fixedPacket().activities[0], narration }] };
}

// Steps through a run until its next step decides what to fix.
async function untilDecide(runId: string) {
  return untilStep(runId, "decide");
}

// Steps through a run until its next step is of the given kind.
async function untilStep(runId: string, kind: StoredQaRun["pendingSteps"][number]["kind"]) {
  for (let step = 0; step < 30; step += 1) {
    const run = await repository.getRun(runId);

    if (run?.pendingSteps[0]?.kind === kind) {
      return run;
    }

    await processNextStep(runId);
  }

  throw new Error(`The run never reached its ${kind} step.`);
}

// Steps through a run until its next step is the re-check of one evaluator
// after QA's revision round.
async function untilRecheck(runId: string, evaluator: string) {
  for (let step = 0; step < 40; step += 1) {
    const run = await repository.getRun(runId);
    const next = run?.pendingSteps[0];

    if (run && (run.revisionRounds ?? 0) > 0 && next?.kind === "check" && next.evaluator === evaluator) {
      return run;
    }

    await processNextStep(runId);
  }

  throw new Error(`The run never reached its ${evaluator} re-check.`);
}

// Runs a run to the end and returns the kind of each step it processed.
async function stepKindsToCompletion(runId: string) {
  const kinds: string[] = [];

  for (let step = 0; step < 60; step += 1) {
    const run = await repository.getRun(runId);

    if (!run || run.pendingSteps.length === 0) {
      return kinds;
    }

    kinds.push(run.pendingSteps[0].kind);
    await processNextStep(runId);
  }

  throw new Error("Run did not finish within 60 steps.");
}

describe("starting checks again once Kyron is connected", () => {
  // A Kyron check of the workspace's course that stopped because Kyron is not connected.
  async function stoppedCheck(workspaceId: string) {
    const run = await startQaRun({
      createdBy: "Course launcher",
      lesson: await saveLesson(workspaceId),
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });

    return runToCompletion(run.id);
  }

  // The admin connects Kyron now, after every check stopped so far.
  function connectKyron(at = Date.now() + 1) {
    mocks.signIn = { access: "write", connectedAt: new Date(at).toISOString(), connectedBy: "Admin" };
  }

  function restart(options: { deadline?: number; limit?: number } = {}) {
    return restartChecksStoppedForKyronSignIn({ deadline: Date.now() + 60_000, limit: 20, ...options });
  }

  beforeEach(() => {
    // No workspace, so no video format is applied when a check starts.
    vi.mocked(getDraftWorkspaceById).mockResolvedValue(null);
  });

  it("starts nothing while Kyron is not connected", async () => {
    await stoppedCheck("ws-1");

    expect(await restart()).toEqual({ started: 0, left: 0 });
  });

  it("starts each check that stopped before Kyron was connected, once, as Run QA again would", async () => {
    const stopped = [await stoppedCheck("ws-1"), await stoppedCheck("ws-2")];

    connectKyron();
    expect(await restart()).toEqual({ started: 2, left: 0 });

    for (const run of stopped) {
      const latest = await repository.getLatestWorkspaceRun(run.workspaceId!, "lesson");

      expect(latest?.id).not.toBe(run.id);
      expect(latest).toMatchObject({ source: "kyron_mcp", target: "lesson", createdBy: "Admin" });
      expect(latest!.pendingSteps.length).toBeGreaterThan(0);
      expect(latest!.events.map((event) => event.message)).toContain(
        "Started by itself because Admin connected Kyron after the previous check stopped without it.",
      );
      expect((await repository.getRun(run.id))!.events.map((event) => event.message)).toContain(
        `Kyron was connected, so QA started this course's check again (run ${latest!.id}).`,
      );
    }

    expect(vi.mocked(logEvent)).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "qa.restarted_after_kyron_connect",
        message: "Kyron is connected, so QA started again on 2 courses whose check had stopped without it.",
      }),
    );

    // The next pass (a worker tick) finds the fresh checks running, and starts nothing.
    expect(await restart()).toEqual({ started: 0, left: 0 });
  });

  it("leaves a check that began after the saved sign-in was made: only a new sign-in starts it", async () => {
    const stoppedAt = Date.parse((await stoppedCheck("ws-1")).completedAt!);

    // The saved sign-in is older than the check, so it is the one that failed.
    connectKyron(stoppedAt - 60_000);
    expect(await restart()).toEqual({ started: 0, left: 0 });

    connectKyron();
    expect(await restart()).toEqual({ started: 1, left: 0 });
  });

  it("leaves a check alone once a newer check of the course followed it", async () => {
    const stopped = await stoppedCheck("ws-1");
    const newer = await startQaRun({
      createdBy: "Tester",
      lesson: (await repository.getLesson(stopped.lessonId))!,
      snapshot: null,
      source: "kyron_mcp",
      target: "lesson",
    });

    connectKyron();
    expect(await restart()).toEqual({ started: 0, left: 0 });
    expect((await repository.getLatestWorkspaceRun("ws-1", "lesson"))?.id).toBe(newer.id);
  });

  it("starts at most the limit, none once the deadline has passed, and leaves the rest to the next pass", async () => {
    await stoppedCheck("ws-1");
    await stoppedCheck("ws-2");
    await stoppedCheck("ws-3");
    connectKyron();

    expect(await restart({ limit: 1 })).toEqual({ started: 1, left: 0 });
    expect(await restart({ deadline: Date.now() - 1 })).toEqual({ started: 0, left: 2 });
    expect(vi.mocked(logEvent)).toHaveBeenLastCalledWith(
      expect.objectContaining({
        event: "qa.restarted_after_kyron_connect",
        message: "Kyron is connected, so QA started again on 0 courses whose check had stopped without it; 2 more start on the next worker ticks.",
      }),
    );
    expect(await restart()).toEqual({ started: 2, left: 0 });
  });

  it("starts nothing for a check stopped for another reason, or stopped more than a week ago", async () => {
    fakeKyronSource(fixedPacket());
    (mocks.kyronSource as { readLesson: () => Promise<never> }).readLesson = async () => {
      throw new KyronMcpError("KYRON_MCP_NOT_CONFIGURED", "KYRON_OAUTH_CLIENT_ID is not set.");
    };
    await stoppedCheck("ws-1");
    mocks.kyronSource = null;
    await stoppedCheck("ws-2");
    connectKyron();

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 8 * 24 * 60 * 60 * 1000);

    try {
      expect(await restart()).toEqual({ started: 0, left: 0 });
    } finally {
      vi.useRealTimers();
    }

    // Within the week, only the check that stopped for the sign-in starts again.
    expect(await restart()).toEqual({ started: 1, left: 0 });
  });

  it("starts a check that stopped before the cause was recorded, told by its message, and words it as a new one", async () => {
    const stopped = await stoppedCheck("ws-1");

    await repository.updateRun(stopped.id, (run) => ({
      ...run,
      stopCause: undefined,
      stageMessage: "Kyron is not connected. Use Connect Kyron first.",
    }));

    // "Use Connect Kyron first" is for the admin only; the owner reads the new
    // wording, on the check page and on the Checks list.
    expect((await getRunDetail(stopped.id, user)).run).toMatchObject({
      stopCause: "kyron_sign_in",
      stageMessage: "QA stopped: Kyron is not connected.",
    });
    expect((await listRunSummaries(user)).find((summary) => summary.id === stopped.id)?.stageMessage).toBe(
      "QA stopped: Kyron is not connected.",
    );

    connectKyron();
    expect(await restart()).toEqual({ started: 1, left: 0 });
  });

  it("never starts an approved check again by itself, whatever its message", async () => {
    const stopped = await stoppedCheck("ws-1");
    const approval = {
      status: "approved" as const,
      requestedAt: stopped.completedAt!,
      snapshotId: null,
      decidedBy: "Tester",
      decidedAt: stopped.completedAt!,
      rendersAllowed: 2,
    };

    // As a check stopped before this change, when its render was refused.
    await repository.updateRun(stopped.id, (run) => ({
      ...run,
      stopCause: undefined,
      stageMessage: "Kyron is not connected. Use Connect Kyron first.",
      renderApproval: approval,
    }));

    const detail = await getRunDetail(stopped.id, user);

    expect(detail.run.stopCause).toBeNull();
    // Worded for staff, without "Use Connect Kyron first", and without a promise.
    expect(detail.run.stageMessage).toBe("QA stopped: Kyron is not connected. The admin connects Kyron on the Kyron page.");
    expect(detail.kyronRestart).toBeNull();

    connectKyron();
    expect(await restart()).toEqual({ started: 0, left: 0 });
  });

  it("starts a check that began before Kyron was connected, even if it stopped just after", async () => {
    const stopped = await stoppedCheck("ws-1");
    const now = Date.now();

    // Its read found no sign-in a moment before the admin's was saved.
    await repository.updateRun(stopped.id, (run) => ({
      ...run,
      createdAt: new Date(now - 60_000).toISOString(),
      completedAt: new Date(now).toISOString(),
    }));
    connectKyron(now - 30_000);

    expect((await getRunDetail(stopped.id, user)).kyronRestart).toBe("starting");
    expect(await restart()).toEqual({ started: 1, left: 0 });
  });

  it("skips a check another pass has just claimed, and takes it over once the claim is old", async () => {
    const stopped = await stoppedCheck("ws-1");

    connectKyron();
    await repository.updateRun(stopped.id, (run) => ({ ...run, restartClaimedAt: new Date().toISOString() }));
    expect(await restart()).toEqual({ started: 0, left: 0 });
    expect((await repository.getLatestWorkspaceRun("ws-1", "lesson"))?.id).toBe(stopped.id);

    // That pass never got to start it (it was stopped, say): another takes over.
    await repository.updateRun(stopped.id, (run) => ({
      ...run,
      restartClaimedAt: new Date(Date.now() - 11 * 60_000).toISOString(),
    }));
    expect(await restart()).toEqual({ started: 1, left: 0 });
    expect((await repository.getRun(stopped.id))!.restartClaimedAt).toBeTruthy();
  });
});

describe("checking a Kyron course's scene pictures", () => {
  // The course's review with the template's opening page and two pictures.
  function pictureReview(): KyronCourseReview {
    const review = courseReview();
    const [opening] = review.activities[0].scenes;

    review.activities[0].scenes = [
      opening,
      { ...opening, id: "2", title: "Equilibrium Reference", formatPage: null, layout: "image_left" },
      { ...opening, id: "3", title: "Simple Harmonic Motion", formatPage: null, layout: "image_left" },
    ];

    return review;
  }

  // Kyron's pictures by scene; a redraw takes the next one queued for it.
  function withPictures(pictures: Record<string, string>, redrawn: Record<string, string[]> = {}, writable = true) {
    const redraws: string[] = [];
    const source = mocks.kyronSource as LessonContentSource;

    Object.assign(source, {
      writable,
      writeBlockedBy: writable ? null : "kyron_access",
      readScenePicture: async (_activityId: string, sceneId: string) =>
        sceneId in pictures ? { bytes: new TextEncoder().encode(pictures[sceneId]), contentType: "image/png" } : null,
      redrawScenePicture: async (_activityId: string, part: string, sceneId: string) => {
        redraws.push(`${part}:${sceneId}`);
        pictures[sceneId] = redrawn[sceneId]?.shift() ?? pictures[sceneId];

        return true;
      },
    });

    return redraws;
  }

  async function kyronCheck() {
    return startQaRun({ createdBy: "Course launcher", lesson: await saveLesson("ws-1"), snapshot: null, source: "kyron_mcp", target: "lesson" });
  }

  it("checks every picture but the template's pages, has Kyron redraw one with stray text, and goes on once it is clean", async () => {
    fakeKyronSource({ ...fixedPacket(), review: pictureReview() });

    const redraws = withPictures({ "1": "template page, palette", "2": "diagram", "3": "diagram + palette" }, { "3": ["diagram, redrawn"] });
    const finished = await runToCompletion((await kyronCheck()).id);

    // The template's opening page is QA's own drawing: never sent to the check.
    expect(redraws).toEqual(["lecture_video:3"]);
    expect(finished.pictureChecks?.map((check) => [check.sceneId, check.status, check.redraws])).toEqual([
      ["2", "clean", 0],
      ["3", "clean", 1],
    ]);
    expect(finished.checks.filter((check) => check.criterionId === "structure.scene-pictures")).toEqual([
      expect.objectContaining({ evaluator: "pictures", activityId: "intro", status: "pass" }),
    ]);
    expect(finished.findings.filter((finding) => finding.evaluator === "pictures")).toEqual([]);
    expect(finished.events.map((event) => event.message)).toEqual(
      expect.arrayContaining([
        'Asked Kyron to redraw the picture of "Simple Harmonic Motion": A color palette with hex codes along the right edge.',
        "Scene pictures: 2 checked, 2 clean (1 after a redraw), 0 left to a person, 0 not checked.",
      ]),
    );
    expect(finished.usageByPurpose["qa.pictures"]).toMatchObject({ calls: 3 });
    expect(finished.stage).toBe("awaiting_approval");
  });

  it("leaves a picture still showing stray text after one redraw to a person, and still asks for the approval", async () => {
    fakeKyronSource({ ...fixedPacket(), review: pictureReview() });

    const redraws = withPictures({ "2": "diagram", "3": "palette" }, { "3": ["palette again"] });
    const finished = await runToCompletion((await kyronCheck()).id);

    expect(redraws).toEqual(["lecture_video:3"]);
    expect(finished.findings.filter((finding) => finding.evaluator === "pictures")).toEqual([
      expect.objectContaining({
        criterionId: "structure.scene-pictures",
        status: "escalated",
        fieldPath: "scenes.3.picture",
        severity: "major",
      }),
    ]);
    // No text fix is tried for a picture.
    expect(finished.usageByPurpose["qa.revision"]).toBeUndefined();
    expect(finished.stage).toBe("awaiting_approval");
  });

  it("never redraws a picture of a course QA may not change", async () => {
    fakeKyronSource({ ...fixedPacket(), review: pictureReview() });

    const redraws = withPictures({ "2": "diagram", "3": "palette" }, {}, false);
    const finished = await runToCompletion((await kyronCheck()).id);

    expect(redraws).toEqual([]);
    expect(finished.pictureChecks?.find((check) => check.sceneId === "3")).toMatchObject({ status: "flagged", redraws: 0 });
  });

  it("leaves a picture of a course whose videos were rendered to a person", async () => {
    fakeKyronSource({ ...fixedPacket(), review: pictureReview() });

    const redraws = withPictures({ "2": "diagram", "3": "palette" });
    const earlier = await kyronCheck();

    // An earlier check of this course requested a render.
    await repository.updateRun(earlier.id, (run) => ({ ...run, pendingSteps: [], stage: "passed", videoRequests: 1 }));

    const finished = await runToCompletion((await kyronCheck()).id);

    expect(redraws).toEqual([]);
    expect(finished.pictureChecks?.find((check) => check.sceneId === "3")).toMatchObject({
      status: "flagged",
      problem: expect.stringMatching(/already rendered, so QA did not have Kyron redraw it\.$/),
    });
  });

  it("stops for the Kyron sign-in when it is lost during the picture check, so connecting Kyron starts it again", async () => {
    fakeKyronSource({ ...fixedPacket(), review: pictureReview() });
    withPictures({ "2": "diagram", "3": "diagram" });
    (mocks.kyronSource as LessonContentSource).readScenePicture = async () => {
      throw new KyronNotConnectedError();
    };

    const finished = await runToCompletion((await kyronCheck()).id);

    expect(finished).toMatchObject({ stage: "blocked", stopCause: "kyron_sign_in", stageMessage: "QA stopped: Kyron is not connected." });
  });

  it("does not check pictures where the source cannot read them", async () => {
    fakeKyronSource({ ...fixedPacket(), review: pictureReview() });

    const finished = await runToCompletion((await kyronCheck()).id);

    expect(finished.pictureChecks).toBeUndefined();
    expect(finished.usageByPurpose["qa.pictures"]).toBeUndefined();
  });
});

async function runToCompletion(runId: string) {
  for (let step = 0; step < 60; step += 1) {
    const run = await repository.getRun(runId);

    if (!run || run.pendingSteps.length === 0) {
      return run!;
    }

    await processNextStep(runId);
  }

  throw new Error("Run did not finish within 60 steps.");
}

async function versionsOf(lessonId: string) {
  return (await repository.listContentVersions({ lessonId }, { page: 1, pageSize: 50 })).items;
}

async function saveLesson(workspaceId: string): Promise<QaLesson> {
  return repository.saveLesson({
    id: `lesson-${workspaceId}`,
    title: "Overfitting",
    domain: "cpe",
    workspaceId,
    ownerId: user.id,
    kyronLessonId: 42,
    createdAt: new Date().toISOString(),
    createdBy: "Tester",
    latestSnapshotId: null,
    latestRunId: null,
  });
}

function fakeWorkspace(id: string): DraftWorkspace {
  return {
    id,
    name: "Overfitting",
    createdBy: { id: user.id, name: user.name, email: user.email },
    kyronDraftId: null,
  } as DraftWorkspace;
}

function fakeSetupSource(overrides: { learningObjective: string; description?: string }) {
  let setup = {
    name: "Why models overfit",
    description: overrides.description ?? "How training and test accuracy diverge.",
    learningObjective: overrides.learningObjective,
    audience: "High-school students",
    assetType: "lesson" as const,
    duration: 480 as const,
  };
  const fields: Record<string, keyof typeof setup> = {
    "setup.name": "name",
    "setup.description": "description",
    "setup.learningObjective": "learningObjective",
    "setup.audience": "audience",
  };
  const unused = async () => {
    throw new Error("not used");
  };

  mocks.setupSource = {
    kind: "workspace_setup",
    readable: true,
    writable: true,
    supportsVideo: false,
    writeBlockedBy: null,
    videoBlockedBy: null,
    readLesson: async () =>
      buildSetupPacket(setup, [{ title: "Source", text: "Overfitting: training and test accuracy diverge." }]),
    readField: async (_lesson, _activityId, fieldPath) => String(setup[fields[fieldPath]] ?? ""),
    writeField: async (_lesson, _activityId, fieldPath, value) => {
      setup = { ...setup, [fields[fieldPath]]: value };
    },
    requestVideo: unused,
    getVideoStatus: unused,
    downloadVideo: unused,
  } satisfies LessonContentSource;

  return {
    current: () => setup,
    edit: (update: Partial<typeof setup>) => {
      setup = { ...setup, ...update };
    },
  };
}

function fakeKyronSource(
  initial: LessonPacket,
  {
    baseline = null,
    captionErrors = [],
    failRender = false,
    video = false,
    writeErrors = [],
  }: {
    baseline?: VideoPollState | null;
    // What each caption read throws, in order; later reads succeed.
    captionErrors?: Error[];
    failRender?: boolean;
    video?: boolean;
    // What each write throws, in order (null writes normally); later writes
    // succeed. A refused write changes nothing.
    writeErrors?: Array<Error | null>;
  } = {},
) {
  let current = structuredClone(initial);
  const refusals = [...writeErrors];
  const captionFailures = [...captionErrors];
  let renders = 0;
  let attempts = 0;
  // Status checks since the last render request, the state each was given,
  // and caption reads.
  let statusChecks = 0;
  const pollStates: Array<VideoPollState | null> = [];
  // Whether the pipeline said each check's finished result would count.
  const resultCounts: Array<boolean | undefined> = [];
  let captionReads = 0;
  let lessonReads = 0;
  // Reads a person's course review asked for.
  let reviewReads = 0;
  // Thrown once by the next course read.
  let readError: Error | null = null;
  const unused = async () => {
    throw new Error("not used");
  };

  mocks.kyronSource = {
    kind: "kyron_mcp",
    readable: true,
    writable: true,
    supportsVideo: video,
    writeBlockedBy: null,
    videoBlockedBy: video ? null : "QA_KYRON_VIDEO",
    readLesson: async (_lesson, options) => {
      lessonReads += 1;
      reviewReads += options?.forReview ? 1 : 0;

      if (readError) {
        const error = readError;

        readError = null;
        throw error;
      }

      return structuredClone(current);
    },
    readField: async (_lesson, activityId, fieldPath) => {
      const activity = current.activities.find((candidate) => candidate.id === activityId);

      return activity ? readActivityField(activity, fieldPath) : null;
    },
    writeField: async (_lesson, activityId, fieldPath, value) => {
      const refusal = refusals.shift();

      if (refusal) {
        throw refusal;
      }

      current = {
        ...current,
        activities: current.activities.map((activity) =>
          activity.id === activityId ? writeActivityField(activity, fieldPath, value) : activity,
        ),
      };
    },
    requestVideo: async () => {
      attempts += 1;

      if (failRender) {
        throw new Error("Kyron timed out after accepting the request.");
      }

      renders += 1;
      statusChecks = 0;

      return `render-${renders}`;
    },
    // Scripted results first; otherwise each render is seen in progress once,
    // then reported done.
    ...(baseline ? { readVideoBaseline: async () => baseline } : {}),
    getVideoStatus: async (_lesson, _jobId, pollState, options) => {
      statusChecks += 1;
      pollStates.push(pollState ?? null);
      resultCounts.push(options?.resultCounts);

      const next = mocks.videoStatuses.shift();

      if (next instanceof Error) {
        throw next;
      }

      return next ?? (statusChecks === 1 ? { status: "pending" } : { status: "done" });
    },
    downloadVideo: unused,
    readRenderedNarration: async () => {
      captionReads += 1;

      const failure = captionFailures.shift();

      if (failure) {
        throw failure;
      }

      return mocks.transcripts[renders - 1] ?? "";
    },
  } satisfies LessonContentSource;

  return {
    attempts: () => attempts,
    captionReads: () => captionReads,
    pollStates: () => pollStates,
    resultCounts: () => resultCounts,
    statusChecks: () => statusChecks,
    renders: () => renders,
    scene: (id: string) => current.activities[0].scenes?.find((scene) => scene.id === id)?.narration ?? "",
    slideText: (id: string) => current.activities[0].scenes?.find((scene) => scene.id === id)?.onScreenText ?? null,
    narration: () => current.activities[0].narration ?? "",
    narrationOf: (activityId: string) =>
      current.activities.find((activity) => activity.id === activityId)?.narration ?? "",
    setNarration: (value: string) => {
      current = { ...current, activities: current.activities.map((activity) => ({ ...activity, narration: value })) };
    },
    lessonReads: () => lessonReads,
    reviewReads: () => reviewReads,
    failNextRead: (error: Error) => {
      readError = error;
    },
    // The review copy Kyron's course gives from now on (QA's copy unchanged).
    setReview: (review: KyronCourseReview) => {
      current = { ...current, review };
    },
  };
}

// A small course review: one asset whose only scene is the template's
// opening page, with a picture.
function courseReview(): KyronCourseReview {
  return {
    lessonFields: [{ label: "Name", value: "Overfitting" }],
    presentation: [{ label: "Slide template", value: "Custom background" }],
    sections: [],
    misconceptions: [],
    vocabulary: [],
    activities: [
      {
        id: "intro",
        name: "Introduction",
        kyronType: "introduction",
        typeLabel: "Introduction",
        sectionId: null,
        script: null,
        question: null,
        explanation: null,
        modelAnswer: null,
        options: [],
        modelAnswers: [],
        questionBank: [],
        knowledge: [],
        scenes: [
          {
            id: "1",
            part: "lecture_video",
            partLabel: "Lecture video",
            title: "Course opening page",
            onScreenText: null,
            narration: "Welcome.",
            layout: "full_bleed_image",
            avatarStyle: "invisible",
            imageFit: "cover",
            formatPage: "opening",
            media: { hasPicture: true, generationFailed: false },
          },
        ],
      },
    ],
  };
}

// Setup findings take the checker's suggestion; lesson findings correct the
// overfitting claim, in the scene that says it when the lesson has scenes.
// Narration-match findings get no text fix (the video is rendered again).
// What the fake revision agent writes on a blank text slide.
const SLIDE_TEXT = ["Memorized noise", "Low training error", "High test error"].join("; ");

function fakeRevision(finding: QaFinding, snapshot: QaLessonSnapshot): Revision | null {
  if (finding.proposedPatch) {
    return { ...finding.proposedPatch, findingIds: [finding.id] };
  }

  const activity = snapshot.activities.find((candidate) => candidate.id === finding.activityId);

  if (!activity) {
    return null;
  }

  // A blank text slide gets its text.
  if (finding.criterionId === "structure.scene-setup" && finding.fieldPath?.endsWith(".onScreenText")) {
    return {
      findingIds: [finding.id],
      activityId: activity.id,
      fieldPath: finding.fieldPath,
      currentValue: readActivityField(activity, finding.fieldPath) ?? "",
      proposedValue: SLIDE_TEXT,
      rationale: "Give the blank text slide its text.",
      protectedField: false,
    };
  }

  // Nonsense text is replaced with real narration in the field it was found in.
  if (finding.criterionId === "structure.no-placeholders" && finding.fieldPath) {
    return {
      findingIds: [finding.id],
      activityId: activity.id,
      fieldPath: finding.fieldPath,
      currentValue: readActivityField(activity, finding.fieldPath) ?? "",
      proposedValue: "Overfitting is when a model memorizes noise in its training data.",
      rationale: "Replace nonsense with real narration.",
      protectedField: false,
    };
  }

  // A typo is fixed in the field it is in (its first occurrence only); text
  // marked "[stuck]" gets no fix.
  if (finding.criterionId === "consistency.cross-field" && finding.fieldPath) {
    const text = readActivityField(activity, finding.fieldPath) ?? "";

    return text.includes("[stuck]")
      ? null
      : {
          findingIds: [finding.id],
          activityId: activity.id,
          fieldPath: finding.fieldPath,
          currentValue: text,
          proposedValue: text.replace("teh ", "the "),
          rationale: "Fix the typo.",
          protectedField: false,
        };
  }

  const scene = activity.scenes?.find((candidate) => candidate.narration?.includes("always improves"));
  const current = scene ? (scene.narration ?? "") : (activity.narration ?? "");

  return {
    findingIds: [finding.id],
    activityId: finding.activityId,
    fieldPath: scene ? `scenes.${scene.id}.narration` : "narration",
    currentValue: current,
    proposedValue: current.replace("always improves", "does not always improve"),
    rationale: "Agree with the reference.",
    protectedField: false,
  };
}

// Flags a vague objective and an off-topic description (critical), both with
// a proposed fix, and an "UNFIXABLE" description with no fix at all.
async function fakeCourseSetup({ snapshot }: EvaluationInput): Promise<EvaluationOutput> {
  const objective = snapshot.lesson.learningObjectives[0] ?? "";
  const description = snapshot.lesson.description ?? "";
  const findings: EvaluationOutput["findings"] = [];

  if (objective.startsWith("Understand")) {
    findings.push(setupFinding("setup.objective-measurable", "setup.learningObjective", "major", objective,
      "Explain how training and test accuracy reveal overfitting."));
  }

  // A polish suggestion: minor, so it waits for a person to apply it.
  if (objective.startsWith("Classify")) {
    findings.push(setupFinding("setup.objective-measurable", "setup.learningObjective", "minor", objective,
      "Explain how training and test accuracy reveal overfitting."));
  }

  if (description === "OFF-TOPIC") {
    findings.push(setupFinding("setup.source-fidelity", "setup.description", "critical", description,
      "How training and test accuracy diverge."));
  }

  if (description === "UNFIXABLE") {
    findings.push({
      ...setupFinding("setup.source-fidelity", "setup.description", "critical", description, ""),
      proposedPatch: null,
    });
  }

  return {
    checks: ["setup.source-fidelity", "setup.objective-measurable", "setup.audience-grounded", "setup.scope-fit", "setup.title-clear"].map(
      (criterionId) => ({
        criterionId,
        evaluator: "course_setup",
        activityId: null,
        status: findings.some((finding) => finding.criterionId === criterionId) ? "fail" : "pass",
        summary: "",
      }),
    ),
    findings,
    usage: [{ purpose: "qa.course_setup", inputTokens: 80, outputTokens: 40, reasoningTokens: 10 }],
  };
}

function setupFinding(
  criterionId: string,
  fieldPath: string,
  severity: "critical" | "major" | "minor",
  currentValue: string,
  proposedValue: string,
): EvaluationOutput["findings"][number] {
  return {
    criterionId,
    evaluator: "course_setup",
    activityId: null,
    fieldPath,
    severity,
    observedText: currentValue,
    expectedBehavior: "Fix it.",
    rationale: "Test finding.",
    evidence: [],
    retest: "Re-check.",
    proposedPatch: { activityId: null, fieldPath, currentValue, proposedValue, rationale: "Test.", protectedField: false },
  };
}

function passing(evaluator: "structural" | "assessment" | "consistency" | "alignment", criteria: string[]) {
  return async ({ snapshot }: EvaluationInput): Promise<EvaluationOutput> => ({
    checks: criteria.flatMap((criterionId) =>
      snapshot.activities.map((activity) => ({
        criterionId,
        evaluator,
        activityId: activity.id,
        status: "pass" as const,
        summary: "ok",
      })),
    ),
    findings: [],
    usage: [],
  });
}

// Flags a "teh" typo in an activity's narration as a minor finding: a
// problem QA fixes itself on a generated Kyron course.
async function fakeConsistency({ activityIds, snapshot }: EvaluationInput): Promise<EvaluationOutput> {
  const activities = snapshot.activities.filter((activity) => !activityIds || activityIds.includes(activity.id));
  const typo = (activity: QaActivity) => Boolean(activity.narration?.includes("teh "));

  return {
    checks: activities.map((activity) => ({
      criterionId: "consistency.cross-field",
      evaluator: "consistency",
      activityId: activity.id,
      status: typo(activity) ? "fail" : "pass",
      summary: "",
    })),
    findings: activities.filter(typo).map((activity) => ({
      criterionId: "consistency.cross-field",
      evaluator: "consistency",
      activityId: activity.id,
      fieldPath: "narration",
      severity: "minor",
      observedText: activity.narration,
      expectedBehavior: "No typos.",
      rationale: "A typo.",
      evidence: [],
      retest: "Re-check.",
    })),
    usage: [],
  };
}

async function fakeFidelity({ activityIds, snapshot }: EvaluationInput): Promise<EvaluationOutput> {
  const activities = snapshot.activities.filter((activity) => !activityIds || activityIds.includes(activity.id));
  const wrong = activities.filter((activity) => activity.narration?.includes("always improves"));

  return {
    checks: activities.map((activity) => ({
      criterionId: "accuracy.claims-supported",
      evaluator: "fidelity",
      activityId: activity.id,
      status: wrong.includes(activity) ? "fail" : "pass",
      summary: "",
    })),
    findings: wrong.map((activity) => ({
      criterionId: "accuracy.claims-supported",
      evaluator: "fidelity",
      activityId: activity.id,
      fieldPath: "narration",
      severity: "major",
      observedText: activity.narration,
      expectedBehavior: "Agree with the reference.",
      rationale: "Contradicts the reference.",
      evidence: [],
      retest: "Re-check.",
    })),
    usage: [{ purpose: "qa.fidelity", inputTokens: 100, outputTokens: 50, reasoningTokens: 10 }],
  };
}

// The first finding other than the length check's (which runs early and is
// only informational).
function firstFinding(run: { findings: QaFinding[] }): QaFinding {
  const finding = run.findings.find((candidate) => candidate.evaluator !== "length");

  if (!finding) {
    throw new Error("The run has no finding besides length.");
  }

  return finding;
}
