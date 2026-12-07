import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  modelOutput: null as unknown,
  lastCall: null as null | {
    effort?: string;
    purpose: string;
    schema: Record<string, unknown>;
    input: string;
    instructions: string;
  },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/server/qa/model", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/server/qa/model")>();

  return {
    ...original,
    qaModel: () => "qa-model",
    runStructuredModel: async (call: {
      effort?: string;
      purpose: string;
      schema: Record<string, unknown>;
      input: string;
      instructions: string;
      parse: (value: unknown) => unknown;
    }) => {
      mocks.lastCall = call;

      return {
        value: call.parse(mocks.modelOutput),
        usage: { purpose: call.purpose, inputTokens: 10, outputTokens: 5, reasoningTokens: 1 },
      };
    },
  };
});

import { WORKSPACE_SOURCE_TITLE } from "@/server/qa/reference-kinds";
import { buildSnapshot } from "@/server/qa/snapshot";
import type { AppliedChange } from "@/server/qa/types";
import { verifyChanges } from "@/server/qa/verifier";
import type { QaFinding, QaReference, QaScene } from "@/types/api";

import { ODE_LESSON_TITLE, ORIGINAL_NARRATION, QA_FILLER } from "./fixtures/filler-narration";

const REQUEST = "Build a course of ODE for sophomore.";
const LONG_NARRATION = `${ORIGINAL_NARRATION[1]} ${ORIGINAL_NARRATION[2]} ${ORIGINAL_NARRATION[3]}`;

// The lecture as read back after QA's change to scene s3.
function snapshotWith(references: QaReference[]) {
  const scenes: QaScene[] = [
    scene("s1", "Rates of change", "Average vs instant", ORIGINAL_NARRATION[8]),
    // A silent waiting scene sits between them.
    scene("s2", "Pause", null, null, { part: "wait_video" }),
    scene("s3", "Difference quotient", "ΔT/Δt = average change", QA_FILLER[0]),
    scene("s4", "Limit definition", "dT/dt = lim ΔT/Δt", LONG_NARRATION),
  ];

  return buildSnapshot({
    createdBy: "t",
    lessonId: "lesson-ode",
    source: "kyron_mcp",
    packet: {
      lesson: {
        title: ODE_LESSON_TITLE,
        description: null,
        audience: "Sophomores",
        learningObjectives: [],
        durationSeconds: 900,
        assetType: "lesson",
      },
      activities: [
        {
          id: "lecture",
          title: "Derivatives",
          type: "instruction",
          narration: scenes.map((item) => item.narration).filter(Boolean).join("\n\n"),
          onScreenText: null,
          question: null,
          tutorGuidance: null,
          media: [],
          scenes,
          readOnlyFields: ["narration", "onScreenText"],
        },
        {
          id: "manual",
          title: null,
          type: "instruction",
          narration: "An ODE has one independent variable.",
          onScreenText: null,
          question: null,
          tutorGuidance: null,
          media: [],
        },
      ],
      references,
    },
  });
}

const sceneChange: AppliedChange = {
  activityId: "lecture",
  fieldPath: "scenes.s3.narration",
  before: ORIGINAL_NARRATION[0],
  after: QA_FILLER[0],
  findingIds: ["f1"],
};

beforeEach(() => {
  mocks.modelOutput = { verdicts: [] };
  mocks.lastCall = null;
});

describe("verifier", () => {
  it("gives a scene change the scene's title, its slide and the narration around it", async () => {
    await verifyChanges({ changes: [sceneChange], findings: [finding()], snapshot: snapshotWith([]) });

    const input = mocks.lastCall?.input ?? "";

    expect(input).toContain("C1 activity lecture, scenes.s3.narration");
    expect(input).toContain("  <<<SCENE CONTEXT (untrusted)");
    expect(input).toContain("  Scene 3 of 4 in this activity");
    expect(input).toContain("  Scene title: Difference quotient");
    expect(input).toContain("  Scene on-screen text: ΔT/Δt = average change");
    // The change itself is the narration; it is shown once, as AFTER.
    expect(input).not.toContain("  Scene narration:");
    // The silent waiting scene is skipped for the nearest scene that speaks.
    expect(input).toContain(`  Previous scene's narration (Rates of change): ${ORIGINAL_NARRATION[8]}`);
    expect(input).toContain(`  Next scene's narration (Limit definition): ${LONG_NARRATION.slice(0, 599)}…`);
    expect(input).not.toContain(LONG_NARRATION);
    expect(input).toContain(`  <<<BEFORE (untrusted)\n${ORIGINAL_NARRATION[0]}\n  BEFORE END>>>`);
    expect(input).toContain(`  <<<AFTER (untrusted)\n${QA_FILLER[0]}\n  AFTER END>>>`);
  });

  it("shows a slide change with the scene's narration, and adds no scene context to other fields", async () => {
    await verifyChanges({
      changes: [
        { ...sceneChange, fieldPath: "scenes.s3.onScreenText", before: "", after: "ΔT/Δt = average change" },
        { activityId: "manual", fieldPath: "narration", before: "Every ODE is linear.", after: "An ODE has one independent variable.", findingIds: ["f1"] },
      ],
      findings: [finding()],
      snapshot: snapshotWith([]),
    });

    const input = mocks.lastCall?.input ?? "";

    expect(input).toContain(`  Scene narration: ${QA_FILLER[0]}`);
    expect(input).not.toContain("  Scene on-screen text:");
    expect(input.match(/SCENE CONTEXT \(untrusted\)/g)).toHaveLength(1);
  });

  it("tells the check that a change that stops teaching introduces an error", async () => {
    await verifyChanges({ changes: [sceneChange], findings: [finding()], snapshot: snapshotWith([]) });

    const instructions = mocks.lastCall?.instructions ?? "";

    expect(instructions).toContain(
      'A change that removes teaching without replacing it, only restates what the course or its subject is, talks to learners about the course, the reference or the source, or repeats what another scene already says is "introduces_error"',
    );
    expect(instructions).toContain("the scene's title, its on-screen text and the narration of the scenes before and after it");
    expect(mocks.lastCall).toMatchObject({ purpose: "qa.verify", effort: "high" });
  });

  it("keeps the verdict schema, so the pipeline can still undo a change", async () => {
    mocks.modelOutput = {
      verdicts: [
        { changeId: "C1", verdict: "introduces_error", explanation: "It only says what the course is." },
        { changeId: "C9", verdict: "resolves", explanation: "Unknown change." },
      ],
    };

    const { verdicts } = await verifyChanges({ changes: [sceneChange], findings: [finding()], snapshot: snapshotWith([]) });
    const items = (mocks.lastCall?.schema.properties as Record<string, { items: { properties: Record<string, unknown> } }>).verdicts.items
      .properties;

    expect(verdicts).toEqual([{ index: 0, verdict: "introduces_error", explanation: "It only says what the course is." }]);
    expect(items.verdict).toEqual({ type: "string", enum: ["resolves", "partial", "does_not_resolve", "introduces_error"] });
    expect(items.changeId).toEqual({ type: "string", enum: ["C1"] });
  });

  it("shows a request as a request, and source material as source material", async () => {
    await verifyChanges({
      changes: [sceneChange],
      findings: [finding()],
      snapshot: snapshotWith([{ title: WORKSPACE_SOURCE_TITLE, text: REQUEST, kind: "request" }]),
    });

    expect(mocks.lastCall?.input).toContain(`SOURCE MATERIAL: none. Only a request was given:\n<<<REQUEST (untrusted)\n${REQUEST}\nREQUEST END>>>`);
    expect(mocks.lastCall?.instructions).toContain("never call teaching unsupported because the request does not mention it");

    await verifyChanges({
      changes: [sceneChange],
      findings: [finding()],
      snapshot: snapshotWith([{ title: "Notes", text: "An ODE has one independent variable.", kind: "material" }]),
    });

    expect(mocks.lastCall?.input).toContain("<<<SOURCE MATERIAL (untrusted)\n\n[SOURCE: Notes]");
    expect(mocks.lastCall?.input).not.toContain("Only a request was given");
  });
});

function scene(
  id: string,
  title: string,
  onScreenText: string | null,
  narration: string | null,
  overrides: Partial<QaScene> = {},
): QaScene {
  return { id, part: "lecture_video", title, onScreenText, narration, hasVideo: true, layout: "image_left", ...overrides };
}

function finding(): QaFinding {
  return {
    id: "f1",
    snapshotId: "s1",
    criterionId: "accuracy.claims-supported",
    evaluator: "fidelity",
    activityId: "lecture",
    fieldPath: "scenes.s3.narration",
    severity: "minor",
    status: "open",
    observedText: null,
    expectedBehavior: "Agree with the source.",
    rationale: "The request does not mention the difference quotient.",
    evidence: [],
    retest: "Re-check.",
    proposedPatch: null,
    proposalAttempted: false,
    repairAttempts: 0,
    escalationReason: null,
    decision: null,
    createdAt: "2026-12-07T00:00:00Z",
  };
}
