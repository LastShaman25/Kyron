import type { QaFinding } from "@/types/api";

// The short status shown next to a finding on the draft page. `active` is
// true while the run still has steps to do.
export function findingOutcome(finding: QaFinding, active = false): string {
  const appliedByPerson = finding.decision?.outcome === "accepted";

  if (finding.status === "fixed") {
    if (appliedByPerson) {
      // Written by the run and not refused or undone since: a successful
      // write clears the note.
      return finding.repairAttempts > 0 && !finding.escalationReason ? "Applied" : "Resolved";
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

    // The note under the finding says what happened.
    if (appliedByPerson && finding.escalationReason) {
      return finding.repairAttempts > 0 ? "Needs a look" : "Not applied";
    }

    return finding.severity === "minor" ? "Suggestion" : "Open";
  }

  return finding.status[0].toUpperCase() + finding.status.slice(1);
}

// Whether the draft page can offer to apply this finding's proposed change.
export function canApplySuggestion(finding: QaFinding): boolean {
  return finding.status === "open" && finding.proposedPatch !== null;
}
