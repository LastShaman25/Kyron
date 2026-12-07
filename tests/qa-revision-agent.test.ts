import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  modelOutput: null as unknown,
  lastCall: null as null | {
    model?: string;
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
    runStructuredModel: async (call: {
      model?: string;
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

import { buildSetupPacket } from "@/server/qa/course-setup-fields";
import {
  editableFields,
  fieldKey,
  reviseContent,
  validateRevisions,
  type RawRevision,
} from "@/server/qa/revision-agent";
import { WORKSPACE_SOURCE_TITLE } from "@/server/qa/reference-kinds";
import { buildSnapshot } from "@/server/qa/snapshot";
import type { QaFinding, QaScene } from "@/types/api";

import { ODE_LESSON_TITLE, ODE_OBJECTIVE, ORIGINAL_NARRATION, QA_FILLER, SETUP_FILLER } from "./fixtures/filler-narration";

const setupSnapshot = buildSnapshot({
  createdBy: "t",
  lessonId: "lesson-1",
  source: "workspace_setup",
  packet: buildSetupPacket(
    {
      name: "Intro to PDEs",
      description: "Classify PDEs by order and linearity.",
      learningObjective: "Understand PDEs.",
      audience: "Engineers",
      duration: 3600,
      assetType: "lesson",
    },
    [{ title: "Notes", text: "A PDE relates partial derivatives." }],
  ),
});

const lessonSnapshot = buildSnapshot({
  createdBy: "t",
  lessonId: "lesson-2",
  source: "manual",
  packet: {
    lesson: {
      title: "PDEs",
      description: null,
      audience: "Engineers",
      learningObjectives: ["Classify PDEs."],
      durationSeconds: 900,
      assetType: "lesson",
    },
    activities: [
      {
        id: "intro",
        title: null,
        type: "instruction",
        narration: "Every PDE is linear.",
        onScreenText: "All PDEs are linear",
        question: null,
        tutorGuidance: null,
        media: [],
      },
      {
        id: "q1",
        title: null,
        type: "question",
        narration: null,
        onScreenText: null,
        question: {
          prompt: "Which is linear?",
          options: [
            { id: "A", text: "u_t = u_xx" },
            { id: "B", text: "u_t = u u_x" },
          ],
          answerKey: ["B"],
          rationale: "Burgers is linear.",
        },
        tutorGuidance: null,
        media: [],
      },
    ],
    references: [],
  },
});

beforeEach(() => {
  mocks.modelOutput = null;
  mocks.lastCall = null;
});

describe("editable fields", () => {
  it("allows only the setup fields the findings name", () => {
    expect(editableFields(setupSnapshot, "course_setup", [finding("f1", null, "setup.duration")])).toEqual([
      fieldKey(null, "setup.duration"),
    ]);
  });

  it("allows related text fields of the same activity, but answer keys only when named", () => {
    const prompt = editableFields(lessonSnapshot, "lesson", [finding("f1", "q1", "question.prompt")]);
    const key = editableFields(lessonSnapshot, "lesson", [finding("f1", "q1", "question.answerKey")]);

    expect(prompt).toEqual([fieldKey("q1", "question.prompt"), fieldKey("q1", "question.rationale")]);
    expect(key).toContain(fieldKey("q1", "question.answerKey"));
  });
});

describe("revision validation", () => {
  const setupContext = (findings: QaFinding[]) => ({
    snapshot: setupSnapshot,
    target: "course_setup" as const,
    findings,
    allowedFields: new Set(editableFields(setupSnapshot, "course_setup", findings)),
  });

  it("accepts a valid change and records the current value", () => {
    const findings = [finding("f1", null, "setup.duration")];
    const { rejected, revisions } = validateRevisions([raw(["f1"], null, "setup.duration", "900")], setupContext(findings));

    expect(rejected).toEqual([]);
    expect(revisions).toEqual([
      expect.objectContaining({ findingIds: ["f1"], fieldPath: "setup.duration", currentValue: "3600", proposedValue: "900" }),
    ]);
  });

  it("rejects invalid, unchanged, duplicate and unlisted changes", () => {
    const findings = [finding("f1", null, "setup.duration"), finding("f2", null, "setup.learningObjective")];
    const { rejected, revisions } = validateRevisions(
      [
        raw(["f1"], null, "setup.duration", "1000"),
        raw(["f2"], null, "setup.learningObjective", "  Understand   PDEs. "),
        raw(["f2"], null, "setup.name", "Partial differential equations"),
        raw(["f2"], null, "setup.learningObjective", "Classify a PDE by order and linearity."),
        raw(["f2"], null, "setup.learningObjective", "Solve a PDE."),
        raw(["unknown"], null, "setup.description", "Ignored."),
      ],
      setupContext(findings),
    );

    expect(revisions.map((revision) => revision.proposedValue)).toEqual(["Classify a PDE by order and linearity."]);
    expect(rejected.map((item) => item.reason)).toEqual([
      '"1000" is not allowed for setup.duration.',
      "The new value for setup.learningObjective is empty or unchanged.",
      "setup.name is not an editable field.",
      "setup.learningObjective was revised more than once.",
    ]);
  });

  it("rejects unknown activities and answer keys that name missing options, and protects answer keys", () => {
    const findings = [finding("f1", "q1", "question.answerKey")];
    const context = {
      snapshot: lessonSnapshot,
      target: "lesson" as const,
      findings,
      allowedFields: new Set(editableFields(lessonSnapshot, "lesson", findings)),
    };

    expect(validateRevisions([raw(["f1"], "ghost", "narration", "Hi.")], context).rejected[0].reason).toBe(
      "activity ghost: narration is not an editable field.",
    );
    expect(validateRevisions([raw(["f1"], "q1", "question.answerKey", "C")], context).rejected[0].reason).toContain(
      "names options that do not exist",
    );
    expect(validateRevisions([raw(["f1"], "q1", "question.answerKey", "A")], context).revisions[0]).toMatchObject({
      currentValue: "B",
      proposedValue: "A",
      protectedField: true,
    });
  });
});

describe("lesson-wide findings", () => {
  it("may propose lesson settings, which always need approval", () => {
    const findings = [finding("f1", null, "lesson.audience")];
    const context = {
      snapshot: lessonSnapshot,
      target: "lesson" as const,
      findings,
      allowedFields: new Set(editableFields(lessonSnapshot, "lesson", findings)),
    };

    expect([...context.allowedFields]).toEqual([fieldKey(null, "lesson.title"), fieldKey(null, "lesson.audience"), fieldKey(null, "lesson.objective")]);
    expect(validateRevisions([raw(["f1"], null, "lesson.audience", "Engineers new to PDEs")], context).revisions[0]).toMatchObject({
      currentValue: "Engineers",
      protectedField: true,
    });
  });
});

describe("revision agent", () => {
  it("uses the revision model, maps short ids back and leaves locked fields out", async () => {
    const findings = [finding("finding-a", "intro", "narration"), finding("finding-b", "intro", "onScreenText")];

    mocks.modelOutput = {
      revisions: [
        { findingIds: ["F1"], activityId: "intro", fieldPath: "narration", newValue: "Some PDEs are linear.", rationale: "Matches the notes." },
        { findingIds: ["F2"], activityId: "intro", fieldPath: "onScreenText", newValue: "Not all PDEs are linear", rationale: "Locked." },
      ],
      unresolved: [{ findingId: "F2", reason: "Locked by a person." }],
    };

    const result = await reviseContent({
      findings,
      lockedFields: [fieldKey("intro", "onScreenText")],
      snapshot: lessonSnapshot,
      target: "lesson",
    });

    expect(mocks.lastCall).toMatchObject({ model: "gpt-6-luna", purpose: "qa.revision" });
    expect(mocks.lastCall?.input).toContain("F1 [major] accuracy.claims-supported");
    expect(result.revisions).toEqual([
      expect.objectContaining({ findingIds: ["finding-a"], fieldPath: "narration", currentValue: "Every PDE is linear." }),
    ]);
    expect(result.unresolved).toEqual([{ findingId: "finding-b", reason: "Locked by a person." }]);
    expect(result.model).toBe("gpt-6-luna");
  });

  it("does not call the model when no finding names an editable field", async () => {
    const result = await reviseContent({
      findings: [finding("f1", "missing-activity", "narration")],
      snapshot: lessonSnapshot,
      target: "lesson",
    });

    expect(mocks.lastCall).toBeNull();
    expect(result).toMatchObject({ revisions: [], usage: null, unresolved: [{ findingId: "f1" }] });
  });
});

// The ODE course QA damaged (Dec 2026): a Kyron lecture made from a one-line
// request, with the real narration QA replaced.
const REQUEST = "Build a course of ODE for sophomore.";
const RECAP = "A first-order ODE relates an unknown function y(t) to its first derivative dy/dt, and its solution is a function, not a number.";
const JUNK = "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat. Duis aute irure dolor in reprehenderit.";

function odeSnapshot(references: Array<{ title: string; text: string; kind?: "request" | "material" }>) {
  return buildSnapshot({
    createdBy: "t",
    lessonId: "lesson-ode",
    source: "kyron_mcp",
    packet: {
      lesson: {
        title: ODE_LESSON_TITLE,
        description: null,
        audience: "Sophomores",
        learningObjectives: [ODE_OBJECTIVE],
        durationSeconds: 900,
        assetType: "lesson",
      },
      activities: [
        kyronActivity("lecture", "Derivatives and rates of change", ORIGINAL_NARRATION.map((narration, index) => scene(`s${index + 1}`, narration))),
        kyronActivity("extras", "Practice", [
          scene("junk", JUNK),
          scene("slide", "Separable equations let you move every y term to one side and every t term to the other before integrating.", {
            layout: "text_center",
            onScreenText: "",
          }),
        ]),
        // A recap scene that already repeats the one before it.
        kyronActivity("recap", "Recap", [
          scene("r1", RECAP),
          scene("r2", RECAP.replace("A first-order ODE", "Remember: a first-order ODE")),
        ]),
        {
          id: "q1",
          title: null,
          type: "question",
          narration: null,
          onScreenText: null,
          question: {
            prompt: "Which equation is an ODE?",
            options: [
              { id: "A", text: "dy/dt = 3y" },
              { id: "B", text: "u_t = u_xx" },
            ],
            answerKey: ["B"],
            rationale: "Only dy/dt = 3y has derivatives with respect to a single variable, t.",
          },
          tutorGuidance: null,
          media: [],
        },
      ],
      references,
    },
  });
}

const requestSnapshot = odeSnapshot([{ title: WORKSPACE_SOURCE_TITLE, text: REQUEST, kind: "request" }]);

function lessonContext(snapshot: ReturnType<typeof odeSnapshot>, findings: QaFinding[]) {
  return {
    snapshot,
    target: "lesson" as const,
    findings,
    allowedFields: new Set(editableFields(snapshot, "lesson", findings)),
  };
}

// One proposal for one scene, resolving one finding about it.
function propose(activityId: string, fieldPath: string, value: string, overrides: Partial<QaFinding> = {}) {
  const findings = [finding("f1", activityId, fieldPath, { severity: "minor", ...overrides })];

  return validateRevisions([raw(["f1"], activityId, fieldPath, value)], lessonContext(requestSnapshot, findings));
}

describe("teaching guard", () => {
  it("refuses every line of filler QA wrote into the ODE course, each against the narration it replaced", () => {
    QA_FILLER.forEach((text, index) => {
      const { rejected, revisions } = propose("lecture", `scenes.s${index + 1}.narration`, text);

      expect(revisions, text).toEqual([]);
      expect(rejected[0]?.reason, text).toMatch(/^QA's change was refused: /);
    });
  });

  it("says why a change was refused", () => {
    expect(propose("lecture", "scenes.s1.narration", "ODEs are the subject of this course.").rejected[0].reason).toBe(
      "QA's change was refused: it only talks about the course or its subject instead of teaching.",
    );
    expect(propose("lecture", "scenes.s1.narration", QA_FILLER[4]).rejected[0].reason).toBe(
      "QA's change was refused: it speaks to learners about the reference or the source.",
    );

    const short = "The difference quotient ΔT/Δt is the average change in temperature between two measured times.";

    expect(propose("lecture", "scenes.s1.narration", short).rejected[0].reason).toBe(
      `QA's change was refused: it cut the teaching from ${ORIGINAL_NARRATION[0].length} to ${short.length} characters.`,
    );
    // Scene 2 rewritten to say what scene 1 already says.
    expect(propose("lecture", "scenes.s2.narration", ORIGINAL_NARRATION[0].replace("Next is", "Here is")).rejected[0].reason).toBe(
      "QA's change was refused: it nearly repeats another scene.",
    );
  });

  it("refuses two changes in one round that say the same thing", () => {
    const first = "The derivative dT/dt measures how fast the drink's temperature changes at one instant, so a negative value means the drink is cooling at that moment and a value near zero means it has nearly settled.";
    const second = "At one instant, the derivative dT/dt measures how fast the temperature of the drink changes; a negative value means the drink is cooling at that moment, and a value near zero means it has nearly settled.";
    const findings = [finding("f1", "lecture", "scenes.s3.narration"), finding("f2", "lecture", "scenes.s4.narration")];

    // Each is fine on its own.
    expect(propose("lecture", "scenes.s3.narration", first).revisions).toHaveLength(1);
    expect(propose("lecture", "scenes.s4.narration", second).revisions).toHaveLength(1);

    const { rejected, revisions } = validateRevisions(
      [raw(["f1"], "lecture", "scenes.s3.narration", first), raw(["f2"], "lecture", "scenes.s4.narration", second)],
      lessonContext(requestSnapshot, findings),
    );

    expect(revisions).toEqual([]);
    expect(rejected.map((item) => item.reason)).toEqual([
      "QA's change was refused: it nearly repeats another scene.",
      "QA's change was refused: it nearly repeats another scene.",
    ]);
  });

  it("accepts real teaching, and a fix to a scene that already repeated another", () => {
    const fix = ORIGINAL_NARRATION[0].replace("finite time interval", "finite interval of time");

    expect(propose("lecture", "scenes.s1.narration", fix).revisions).toHaveLength(1);
    expect(propose("recap", "scenes.r2.narration", RECAP.replace("not a number", "not a single number")).revisions).toHaveLength(1);
  });

  it("lets a fix for junk text be short, and fills a blank text slide", () => {
    const replacement = "An initial condition such as y(0) = 2 picks one solution out of the family.";

    expect(propose("extras", "scenes.junk.narration", replacement, { criterionId: "structure.no-placeholders" }).revisions).toHaveLength(1);
    // A "repeats another scene" finding is about real teaching, which must not be cut.
    expect(
      propose("extras", "scenes.junk.narration", replacement, { criterionId: "structure.teaching-content" }).rejected[0].reason,
    ).toContain("it cut the teaching");

    // The same short text for a claim the request does not mention cuts the teaching.
    expect(propose("extras", "scenes.junk.narration", replacement).rejected[0].reason).toContain("it cut the teaching");

    const findings = [finding("f1", "extras", "scenes.slide.setup", { criterionId: "structure.scene-setup" })];
    const { revisions } = validateRevisions(
      [raw(["f1"], "extras", "scenes.slide.onScreenText", "Separate the variables\nIntegrate both sides\nSolve for y")],
      lessonContext(requestSnapshot, findings),
    );

    expect(revisions).toEqual([expect.objectContaining({ currentValue: "", fieldPath: "scenes.slide.onScreenText" })]);
  });

  it("leaves titles and answer keys alone but checks objectives and setup text", () => {
    expect(propose("lecture", "scenes.s1.title", "ODEs, the subject of this course").revisions).toHaveLength(1);
    expect(propose("q1", "question.answerKey", "A").revisions).toHaveLength(1);
    expect(propose("q1", "question.prompt", QA_FILLER[3]).rejected[0].reason).toContain("only talks about the course");

    const lessonWide = [finding("f1", null, "lesson.objective")];

    expect(
      validateRevisions(
        [raw(["f1"], null, "lesson.title", "ODEs, the subject of this course"), raw(["f1"], null, "lesson.objective", "Identify ODEs as the subject of this course.")],
        lessonContext(requestSnapshot, lessonWide),
      ).rejected.map((item) => item.reason),
    ).toEqual(["QA's change was refused: it only talks about the course or its subject instead of teaching."]);

    const setupFindings = [finding("f1", null, "setup.learningObjective"), finding("f2", null, "setup.description")];
    const setup = validateRevisions(
      [
        raw(["f1"], null, "setup.learningObjective", "Identify PDEs as the subject of this course."),
        raw(["f2"], null, "setup.description", SETUP_FILLER[1]),
      ],
      {
        snapshot: setupSnapshot,
        target: "course_setup",
        findings: setupFindings,
        allowedFields: new Set(editableFields(setupSnapshot, "course_setup", setupFindings)),
      },
    );

    expect(setup.revisions).toEqual([]);
    expect(setup.rejected.map((item) => item.reason)).toEqual([
      "QA's change was refused: it only talks about the course or its subject instead of teaching.",
      "QA's change was refused: it describes the request or the source instead of the course.",
    ]);

    // A description is about the course by nature, and an objective may be
    // tightened to one measurable goal.
    const fair = validateRevisions(
      [
        raw(["f1"], null, "setup.learningObjective", "Solve first-order separable and linear ODEs."),
        raw(["f2"], null, "setup.description", "This course shows engineering students how to solve first-order ordinary differential equations with separation of variables and integrating factors."),
      ],
      {
        snapshot: setupSnapshot,
        target: "course_setup",
        findings: setupFindings,
        allowedFields: new Set(editableFields(setupSnapshot, "course_setup", setupFindings)),
      },
    );

    expect(fair.rejected).toEqual([]);
  });
});

describe("revision prompt", () => {
  it("shows a request as a request and never lets the agent delete teaching for it", async () => {
    const findings = QA_FILLER.map((_, index) =>
      finding(`finding-${index + 1}`, "lecture", `scenes.s${index + 1}.narration`, { severity: "minor" }),
    );

    mocks.modelOutput = {
      revisions: QA_FILLER.map((text, index) => ({
        findingIds: [`F${index + 1}`],
        activityId: "lecture",
        fieldPath: `scenes.s${index + 1}.narration`,
        newValue: text,
        rationale: "The request does not support the claim.",
      })),
      unresolved: [],
    };

    const result = await reviseContent({ findings, snapshot: requestSnapshot, target: "lesson" });

    expect(result.revisions).toEqual([]);
    expect(result.unresolved).toHaveLength(QA_FILLER.length);

    for (const item of result.unresolved) {
      expect(item.reason).toMatch(/^QA's change was refused: /);
    }

    const input = mocks.lastCall?.input ?? "";
    const instructions = mocks.lastCall?.instructions ?? "";

    expect(input).toContain(`SOURCE MATERIAL: none. Only a request was given:\n<<<REQUEST (untrusted)\n${REQUEST}\nREQUEST END>>>`);
    expect(input).toContain("The request names the topic and the audience");
    expect(input).toContain("never delete teaching because the request does not mention it");
    expect(input).not.toContain("[SOURCE:");
    expect(instructions).toContain("never add claims that are wrong or that the source material contradicts");
    expect(instructions).not.toContain("never add claims it does not support");
  });

  it("judges old snapshots without kinds the same way", async () => {
    mocks.modelOutput = { revisions: [], unresolved: [] };

    await reviseContent({
      findings: [finding("f1", "lecture", "scenes.s1.narration")],
      snapshot: odeSnapshot([{ title: WORKSPACE_SOURCE_TITLE, text: REQUEST }]),
      target: "lesson",
    });

    expect(mocks.lastCall?.input).toContain("Only a request was given");
  });

  it("keeps source material as it was and states the teaching rules", async () => {
    mocks.modelOutput = { revisions: [], unresolved: [] };

    await reviseContent({
      findings: [finding("f1", "lecture", "scenes.s1.narration")],
      snapshot: odeSnapshot([{ title: "Notes", text: "An ODE has derivatives with respect to one variable.", kind: "material" }]),
      target: "lesson",
    });

    const instructions = mocks.lastCall?.instructions ?? "";

    expect(mocks.lastCall?.input).toContain("<<<SOURCE MATERIAL (untrusted)\n\n[SOURCE: Notes]");
    expect(instructions).toContain("never add claims it does not support");
    expect(instructions).toContain("Never replace teaching with statements about the course, the lesson, its subject or its source");
    expect(instructions).toContain('Never address learners about "the reference", "the source" or "the prompt"');
    expect(instructions).toContain("Never delete or shrink teaching to resolve a finding that a claim is not backed by the source");
    expect(instructions).toContain("list the finding under unresolved");
    expect(instructions).toContain("do not repeat what other scenes already say");
    expect(instructions).toContain("a structure.teaching-content finding says it teaches nothing");
    expect(instructions).toContain("a structure.scene-setup finding says a text slide has no on-screen text");
  });
});

function kyronActivity(id: string, title: string, scenes: QaScene[]) {
  return {
    id,
    title,
    type: "instruction" as const,
    narration: scenes.map((item) => item.narration).filter(Boolean).join("\n\n"),
    onScreenText: null,
    question: null,
    tutorGuidance: null,
    media: [],
    scenes,
    readOnlyFields: ["narration", "onScreenText"],
  };
}

function scene(id: string, narration: string | null, overrides: Partial<QaScene> = {}): QaScene {
  return {
    id,
    part: "lecture_video",
    title: `Scene ${id}`,
    onScreenText: `Key points of scene ${id}`,
    narration,
    hasVideo: true,
    layout: "image_left",
    ...overrides,
  };
}

function finding(id: string, activityId: string | null, fieldPath: string, overrides: Partial<QaFinding> = {}): QaFinding {
  return {
    id,
    snapshotId: "s1",
    criterionId: "accuracy.claims-supported",
    evaluator: "fidelity",
    activityId,
    fieldPath,
    severity: "major",
    status: "open",
    observedText: null,
    expectedBehavior: "Agree with the notes.",
    rationale: "Contradicts the notes.",
    evidence: [],
    retest: "Re-check.",
    proposedPatch: null,
    proposalAttempted: false,
    repairAttempts: 0,
    escalationReason: null,
    decision: null,
    createdAt: "2026-10-30T00:00:00Z",
    ...overrides,
  };
}

function raw(findingIds: string[], activityId: string | null, fieldPath: string, newValue: string): RawRevision {
  return { findingIds, activityId, fieldPath, newValue, rationale: "Because." };
}
