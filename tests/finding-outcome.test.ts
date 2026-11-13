import { describe, expect, it } from "vitest";

import { canApplySuggestion, findingOutcome } from "@/features/qa/finding-outcome";
import type { QaFinding } from "@/types/api";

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
    expect(findingOutcome(finding({}))).toBe("Suggestion");
    expect(canApplySuggestion(finding({}))).toBe(true);
    expect(canApplySuggestion(finding({ proposedPatch: null }))).toBe(false);
    expect(canApplySuggestion(finding({ status: "fixed" }))).toBe(false);
  });

  it("shows Applying… while the run works and Applied once it is fixed", () => {
    expect(findingOutcome(finding({ status: "accepted", decision: accepted }), true)).toBe("Applying…");
    expect(findingOutcome(finding({ status: "open", decision: accepted, repairAttempts: 1 }), true)).toBe("Applying…");
    expect(findingOutcome(finding({ status: "fixed", decision: accepted, repairAttempts: 1 }))).toBe("Applied");
  });

  it("says when an applied change could not be written or needs a look", () => {
    expect(
      findingOutcome(finding({ decision: accepted, proposedPatch: null, escalationReason: "The field changed." })),
    ).toBe("Not applied");
    expect(
      findingOutcome(
        finding({ decision: accepted, proposedPatch: null, repairAttempts: 1, escalationReason: "Applied, but not re-checked." }),
      ),
    ).toBe("Needs a look");
  });

  it("does not claim Applied when the change was never written", () => {
    expect(
      findingOutcome(finding({ status: "fixed", decision: accepted, repairAttempts: 0, escalationReason: "Not applied: boom" })),
    ).toBe("Resolved");
  });

  it("keeps the automatic-fix labels", () => {
    expect(findingOutcome(finding({ status: "fixed", severity: "major", repairAttempts: 1 }))).toBe("Fixed automatically");
    expect(findingOutcome(finding({ status: "fixed" }))).toBe("Resolved");
    expect(findingOutcome(finding({ status: "open", severity: "major" }))).toBe("Open");
    expect(findingOutcome(finding({ status: "escalated", escalationReason: "Needs a person." }))).toBe("Needs a person.");
  });
});
