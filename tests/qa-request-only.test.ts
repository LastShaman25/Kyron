import { beforeEach, describe, expect, it, vi } from "vitest";

// A course made from a one-line prompt has no source material: QA must not
// check claims against the prompt, and the setup check plans the course from
// the prompt's topic and audience instead of shrinking it to the prompt.

const mocks = vi.hoisted(() => ({
  modelOutput: null as unknown,
  calls: [] as Array<{ purpose: string; instructions: string; input: string }>,
  links: [] as Array<{ id: string }>,
  files: [] as Array<{ id: string; originalName: string; extractedText: string | null }>,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/server/qa/repository", () => ({
  getRubricApproval: vi.fn(async () => null),
  saveRubricApproval: vi.fn(),
}));
vi.mock("@/server/drafts/workspace-source-files/repository", () => ({
  listWorkspaceSourceFiles: vi.fn(async () => mocks.links),
}));
vi.mock("@/server/source-files/repository", () => ({
  getSourceFilesByIds: vi.fn(async (ids: string[]) => mocks.files.filter((file) => ids.includes(file.id))),
}));
vi.mock("@/server/qa/model", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/server/qa/model")>();

  return {
    ...original,
    runStructuredModel: async (call: {
      purpose: string;
      instructions: string;
      input: string;
      parse: (value: unknown) => unknown;
    }) => {
      mocks.calls.push({ purpose: call.purpose, instructions: call.instructions, input: call.input });

      return {
        value: call.parse(mocks.modelOutput),
        usage: { purpose: call.purpose, inputTokens: 10, outputTokens: 5, reasoningTokens: 1 },
      };
    },
  };
});

import { buildSetupPacket } from "@/server/qa/course-setup-fields";
import { evaluateCourseSetup } from "@/server/qa/evaluators/course-setup";
import { evaluateFidelity, REQUEST_ONLY_NOTE } from "@/server/qa/evaluators/fidelity";
import { WORKSPACE_SOURCE_TITLE } from "@/server/qa/reference-kinds";
import { getRubricPack } from "@/server/qa/rubrics";
import { buildSnapshot } from "@/server/qa/snapshot";
import { loadWorkspaceReferences } from "@/server/qa/workspace-references";
import type { QaReference } from "@/types/api";

import { ODE_LESSON_TITLE, ORIGINAL_NARRATION, SETUP_FILLER } from "./fixtures/filler-narration";

const PROMPT = "Build a course of ODE for sophomore.";
const REQUEST: QaReference = { title: WORKSPACE_SOURCE_TITLE, text: PROMPT, kind: "request" };
const NOTES = "An ordinary differential equation relates a function of one variable to its derivatives. Every ODE is linear.";
const MATERIAL: QaReference[] = [
  { title: WORKSPACE_SOURCE_TITLE, text: PROMPT, kind: "material" },
  { title: "ode-notes.pdf", text: NOTES, kind: "material" },
];

beforeEach(() => {
  mocks.modelOutput = null;
  mocks.calls = [];
  mocks.links = [];
  mocks.files = [];
});

describe("workspace reference kinds", () => {
  const load = (sourceText: string) =>
    loadWorkspaceReferences({ ownerId: "owner-1", sourceText, workspaceId: "workspace-1" });

  it("calls a prompt alone a request", async () => {
    expect(await load(PROMPT)).toEqual([REQUEST]);
  });

  it("calls the prompt and every file material once a file has text", async () => {
    mocks.links = [{ id: "file-1" }];
    mocks.files = [{ id: "file-1", originalName: "ode-notes.pdf", extractedText: NOTES }];

    expect(await load(PROMPT)).toEqual(MATERIAL);
  });

  it("still calls the prompt a request when the linked file has no text", async () => {
    mocks.links = [{ id: "file-1" }];
    mocks.files = [{ id: "file-1", originalName: "scan.pdf", extractedText: "  " }];

    expect(await load(PROMPT)).toEqual([REQUEST]);
  });

  it("calls long pasted text material", async () => {
    const pasted = ORIGINAL_NARRATION.join("\n\n");

    expect(pasted.length).toBeGreaterThanOrEqual(1_000);
    expect(await load(pasted)).toEqual([{ title: WORKSPACE_SOURCE_TITLE, text: pasted, kind: "material" }]);
  });

  it("marks files material even with no pasted text", async () => {
    mocks.links = [{ id: "file-1" }];
    mocks.files = [{ id: "file-1", originalName: "ode-notes.pdf", extractedText: NOTES }];

    expect(await load("")).toEqual([MATERIAL[1]]);
  });
});

function lessonSnapshot(references: QaReference[]) {
  return buildSnapshot({
    createdBy: "t",
    lessonId: "lesson-ode",
    source: "manual",
    packet: {
      lesson: {
        title: ODE_LESSON_TITLE,
        description: null,
        audience: "Sophomores",
        learningObjectives: ["Recognize and classify ordinary differential equations."],
        durationSeconds: 900,
        assetType: "lesson",
      },
      activities: [
        {
          id: "intro",
          title: null,
          type: "instruction",
          narration: ORIGINAL_NARRATION[7],
          onScreenText: null,
          question: null,
          tutorGuidance: null,
          media: [],
        },
        {
          id: "linear",
          title: null,
          type: "instruction",
          narration: "Not every ODE is linear: y' = y^2 is nonlinear.",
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

describe("fidelity with only a request", () => {
  it("does not call the model and records every activity as not tested", async () => {
    const output = await evaluateFidelity({
      snapshot: lessonSnapshot([REQUEST]),
      rubric: await getRubricPack("cpe"),
      activityIds: null,
    });

    expect(mocks.calls).toEqual([]);
    expect(output.findings).toEqual([]);
    expect(output.usage).toEqual([]);
    expect(output.checks).toEqual(
      ["intro", "linear"].map((activityId) => ({
        criterionId: "accuracy.claims-supported",
        evaluator: "fidelity",
        activityId,
        status: "not_tested",
        summary: REQUEST_ONLY_NOTE,
      })),
    );
  });

  it("treats an older snapshot's lone short prompt (no kind saved) the same way", async () => {
    const output = await evaluateFidelity({
      snapshot: lessonSnapshot([{ title: WORKSPACE_SOURCE_TITLE, text: PROMPT }]),
      rubric: await getRubricPack("cpe"),
      activityIds: ["intro"],
    });

    expect(mocks.calls).toEqual([]);
    expect(output.findings).toEqual([]);
    expect(output.checks.map((check) => [check.activityId, check.status])).toEqual([["intro", "not_tested"]]);
  });

  it("still checks claims against real source material", async () => {
    mocks.modelOutput = {
      claims: [
        {
          activityId: "linear",
          fieldPath: "narration",
          claimQuote: "Not every ODE is linear",
          importance: "core",
          verdict: "contradicted",
          referenceTitle: "ode-notes.pdf",
          referenceQuote: "Every ODE is linear.",
          explanation: "The notes say every ODE is linear.",
        },
        {
          activityId: "intro",
          fieldPath: "narration",
          claimQuote: "The order of the differential equation is set by the highest derivative that appears",
          importance: "core",
          verdict: "insufficient",
          referenceTitle: null,
          referenceQuote: null,
          explanation: "The notes do not define order.",
        },
      ],
    };

    const output = await evaluateFidelity({
      snapshot: lessonSnapshot(MATERIAL),
      rubric: await getRubricPack("cpe"),
      activityIds: null,
    });

    expect(mocks.calls.map((call) => call.purpose)).toEqual(["qa.fidelity"]);
    expect(mocks.calls[0].input).toContain("[REFERENCE: ode-notes.pdf]");
    expect(output.checks.map((check) => [check.activityId, check.status])).toEqual([
      ["intro", "needs_review"],
      ["linear", "fail"],
    ]);
    expect(output.findings.map((finding) => [finding.activityId, finding.severity])).toEqual([
      ["linear", "critical"],
      ["intro", "minor"],
    ]);
  });
});

function setupSnapshot(references: QaReference[], description: string) {
  return buildSnapshot({
    createdBy: "t",
    lessonId: "lesson-ode-setup",
    source: "workspace_setup",
    packet: buildSetupPacket(
      {
        name: ODE_LESSON_TITLE,
        description,
        learningObjective: "Classify ordinary differential equations by order and linearity and solve first-order separable equations.",
        audience: "Sophomore undergraduates",
        duration: 900,
        assetType: "lesson",
      },
      references,
    ),
  });
}

const DESCRIPTION =
  "Sophomores learn what an ordinary differential equation is, how to read derivative notation, how to classify equations by order and linearity, and how to solve first-order separable and linear equations with initial conditions, using cooling and growth models.";

function setupReview(issues: unknown[] = []) {
  return {
    verdicts: [
      { criterionId: "setup.source-fidelity", status: "pass", summary: "On topic." },
      { criterionId: "setup.objective-measurable", status: "pass", summary: "Measurable." },
    ],
    issues,
  };
}

function setupIssue(fieldPath: string, proposedValue: string) {
  return {
    criterionId: "setup.source-fidelity",
    fieldPath,
    severity: "minor",
    problem: "The setup should match the request.",
    evidenceQuote: PROMPT,
    proposedValue,
    rationale: "The request names only the subject.",
  };
}

describe("course setup with only a request", () => {
  it("asks for a setup that plans the requested topic, not one shrunk to the request", async () => {
    mocks.modelOutput = setupReview();

    const output = await evaluateCourseSetup({
      snapshot: setupSnapshot([REQUEST], DESCRIPTION),
      rubric: await getRubricPack("cpe"),
      activityIds: null,
    });
    const [call] = mocks.calls;

    expect(call.purpose).toBe("qa.course_setup");
    expect(call.instructions).toContain("plan the standard content a course on that topic teaches");
    expect(call.instructions).toContain("Never shrink the description or learning objective");
    expect(call.instructions).toContain("never because the request names no concepts");
    expect(call.instructions).not.toContain("must describe what the source material actually teaches");
    expect(call.input).toContain("<<<COURSE REQUEST");
    expect(call.input).toContain(PROMPT);
    expect(call.input).not.toContain("<<<SOURCE MATERIAL");
    expect(call.input).toContain("Concepts the request does not name are expected");
    // The model's verdict on topic and level stands for setup.source-fidelity.
    expect(output.checks.find((check) => check.criterionId === "setup.source-fidelity")?.status).toBe("pass");
  });

  it("keeps the source-material instructions when there is real material", async () => {
    mocks.modelOutput = setupReview();

    await evaluateCourseSetup({
      snapshot: setupSnapshot(MATERIAL, DESCRIPTION),
      rubric: await getRubricPack("cpe"),
      activityIds: null,
    });
    const [call] = mocks.calls;

    expect(call.instructions).toContain(
      "The setup must describe what the source material actually teaches, for the stated audience.",
    );
    expect(call.instructions).toContain(
      "quote the source material exactly as evidence when the problem concerns its content",
    );
    expect(call.instructions).not.toContain("No source material was given");
    expect(call.input).toContain("<<<SOURCE MATERIAL");
    expect(call.input).toContain("[SOURCE: ode-notes.pdf]");
    expect(call.input).not.toContain("COURSE REQUEST");
    expect(call.input).toContain(
      "setup.source-fidelity: The description and learning objective describe what the source material actually teaches",
    );
  });

  it("does not keep a suggested value that describes the request or only names the subject", async () => {
    mocks.modelOutput = setupReview([
      setupIssue("setup.description", SETUP_FILLER[1]),
      setupIssue("setup.learningObjective", SETUP_FILLER[0]),
      setupIssue("setup.description", "Sophomores."),
    ]);

    const output = await evaluateCourseSetup({
      snapshot: setupSnapshot([REQUEST], DESCRIPTION),
      rubric: await getRubricPack("cpe"),
      activityIds: null,
    });

    expect(output.findings).toHaveLength(3);
    expect(output.findings.map((finding) => finding.proposedPatch)).toEqual([null, null, null]);
    expect(output.findings[0].rationale).toContain("was not kept");
    expect(output.findings[0].evidence[0]).toEqual({ kind: "reference", label: "Course request", quote: PROMPT });
  });

  it("keeps a suggested value that plans real content", async () => {
    const objective = "Solve first-order separable and linear ODEs and interpret their solutions in cooling and growth models.";

    mocks.modelOutput = setupReview([setupIssue("setup.learningObjective", objective)]);

    const output = await evaluateCourseSetup({
      snapshot: setupSnapshot([REQUEST], DESCRIPTION),
      rubric: await getRubricPack("cpe"),
      activityIds: null,
    });

    expect(output.findings[0].proposedPatch?.proposedValue).toBe(objective);
    expect(output.findings[0].rationale).toBe("The request names only the subject.");
  });

  it("keeps any suggested value when there is real material", async () => {
    mocks.modelOutput = setupReview([setupIssue("setup.description", "Sophomores.")]);

    const output = await evaluateCourseSetup({
      snapshot: setupSnapshot(MATERIAL, DESCRIPTION),
      rubric: await getRubricPack("cpe"),
      activityIds: null,
    });

    expect(output.findings[0].proposedPatch?.proposedValue).toBe("Sophomores.");
    expect(output.findings[0].evidence[0].label).toBe("Source material");
    expect(output.findings[0].retest).toBe("Re-check the course setup against the source material.");
  });
});
