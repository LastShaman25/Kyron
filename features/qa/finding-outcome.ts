import type { QaFinding } from "@/types/api";

// The short status shown next to a finding on the draft page. `active` is
// true while the run still has steps to do.
export function findingOutcome(finding: QaFinding, active = false): string {
  const appliedByPerson = finding.decision?.outcome === "accepted";

  if (finding.status === "fixed") {
    if (appliedByPerson) {
      return "Applied";
    }

    return finding.repairAttempts > 0 ? "Fixed automatically" : "Resolved";
  }

  if (finding.status === "escalated") {
    return finding.escalationReason ?? "Needs a decision";
  }

  if (finding.status === "accepted") {
    return active ? "Applying…" : "Accepted";
  }

  if (finding.status === "open") {
    // An applied change is open again until the re-check confirms it.
    if (appliedByPerson && active) {
      return "Applying…";
    }

    if (appliedByPerson && finding.escalationReason) {
      return "Not applied";
    }

    return finding.severity === "minor" ? "Suggestion" : "Open";
  }

  return finding.status[0].toUpperCase() + finding.status.slice(1);
}

// Whether the draft page can offer to apply this finding's proposed change.
export function canApplySuggestion(finding: QaFinding): boolean {
  return finding.status === "open" && finding.proposedPatch !== null;
}
