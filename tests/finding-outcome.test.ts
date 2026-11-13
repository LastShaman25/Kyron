import { describe, expect, it } from "vitest";

import { canApplySuggestion, findingOutcome } from "@/features/qa/finding-outcome";
import { findingStatusDisplay, isKyronLesson, stageDisplay } from "@/features/qa/labels";
import type { QaFinding } from "@/types/api";

// The three kinds of run: a course setup, a generated Kyron course and a
// pasted lesson.
const setup = { source: "workspace_setup", target: "course_setup" } as const;
const kyron = { source: "kyron_mcp", target: "lesson" } as const;
const pasted = { source: "manual", target: "lesson" } as const;

const patch = {
  activityId: null,
  fieldPath: "setup.learningObjective",
  currentValue: "Old",
  proposedValue: "New",
  rationale: "Clearer.",
  protectedField: false,
};
const accepted = { outcome: "accepted" as const, reason: "", decidedBy: "Tester", decidedAt: "2026-11-13T00:00:00Z" };

function finding(overrides: Partial<QaFinding>): QaFinding {
  return {
    severity: "minor",
    status: "open",
    proposedPatch: patch,
    repairAttempts: 0,
    escalationReason: null,
    decision: null,
    ...overrides,
  } as QaFinding;
}

describe("finding labels on the draft page", () => {
  it("offers a minor open finding with a change as a suggestion to apply", () => {
    expect(findingOutcome(finding({}), setup)).toBe("Suggestion");
    expect(canApplySuggestion(finding({}))).toBe(true);
    expect(canApplySuggestion(finding({ proposedPatch: null }))).toBe(false);
    expect(canApplySuggestion(finding({ status: "fixed" }))).toBe(false);
  });

  it("shows Applying… while the run works and Applied once it is fixed", () => {
    expect(findingOutcome(finding({ status: "accepted", decision: accepted }), setup, true)).toBe("Applying…");
    expect(findingOutcome(finding({ status: "open", decision: accepted, repairAttempts: 1 }), setup, true)).toBe(
      "Applying…",
    );
    expect(findingOutcome(finding({ status: "fixed", decision: accepted, repairAttempts: 1 }), setup)).toBe("Applied");
  });

  it("says when an applied change could not be written or needs a look", () => {
    expect(
      findingOutcome(finding({ decision: accepted, proposedPatch: null, escalationReason: "The field changed." }), setup),
    ).toBe("Not applied");
    expect(
      findingOutcome(
        finding({ decision: accepted, proposedPatch: null, repairAttempts: 1, escalationReason: "Applied, but not re-checked." }),
        setup,
      ),
    ).toBe("Needs a look");
  });

  it("does not claim Applied when the change was never written", () => {
    expect(
      findingOutcome(
        finding({ status: "fixed", decision: accepted, repairAttempts: 0, escalationReason: "Not applied: boom" }),
        setup,
      ),
    ).toBe("Resolved");
  });

  it("keeps the automatic-fix labels", () => {
    expect(findingOutcome(finding({ status: "fixed", severity: "major", repairAttempts: 1 }), setup)).toBe(
      "Fixed automatically",
    );
    expect(findingOutcome(finding({ status: "fixed" }), setup)).toBe("Resolved");
    expect(findingOutcome(finding({ status: "open", severity: "major" }), setup)).toBe("Open");
    expect(findingOutcome(finding({ status: "escalated", escalationReason: "Needs a person." }), setup)).toBe(
      "Needs a person.",
    );
    expect(findingOutcome(finding({ status: "escalated" }), setup)).toBe("Needs a decision");
  });

  it("names what QA could not fix on a generated course, and asks no one to decide or apply", () => {
    expect(findingOutcome(finding({ status: "escalated", escalationReason: "Still failing after 2 automatic fixes." }), kyron)).toBe(
      "Not fixed by QA: Still failing after 2 automatic fixes.",
    );
    expect(findingOutcome(finding({ status: "escalated" }), kyron)).toBe("Not fixed by QA");
    // A minor finding QA left is noted, not offered as a suggestion.
    expect(findingOutcome(finding({}), kyron)).toBe("Noted");
    expect(findingOutcome(finding({}), kyron, true)).toBe("Open");
    expect(findingOutcome(finding({ status: "fixed", repairAttempts: 1 }), kyron)).toBe("Fixed automatically");
  });

  it("keeps asking a person to decide on a pasted lesson", () => {
    expect(findingOutcome(finding({ status: "escalated", escalationReason: "Needs a person." }), pasted)).toBe(
      "Needs a person.",
    );
    expect(findingOutcome(finding({ status: "escalated" }), pasted)).toBe("Needs a decision");
    expect(findingOutcome(finding({}), pasted)).toBe("Suggestion");
  });
});

describe("escalation labels by run", () => {
  it("treats only a generated Kyron course as one QA fixes on its own", () => {
    expect(isKyronLesson(kyron)).toBe(true);
    expect(isKyronLesson(pasted)).toBe(false);
    expect(isKyronLesson(setup)).toBe(false);
  });

  it("says Not fixed by QA on a generated course and Needs decision on a pasted lesson or course setup", () => {
    expect(findingStatusDisplay("escalated", pasted).label).toBe("Needs decision");
    expect(stageDisplay("escalated", pasted).label).toBe("Needs decision");
    expect(findingStatusDisplay("escalated", kyron)).toEqual({ label: "Not fixed by QA", variant: "warning" });
    expect(findingStatusDisplay("escalated", setup).label).toBe("Needs decision");
    expect(findingStatusDisplay("escalated").label).toBe("Needs decision");
    expect(stageDisplay("escalated", kyron).label).toBe("Not fixed by QA");
    expect(stageDisplay("escalated", setup).label).toBe("Needs decision");
    expect(stageDisplay("passed", kyron).label).toBe("Passed");
    expect(findingStatusDisplay("open", kyron).label).toBe("Open");
  });
});
