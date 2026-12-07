import type {
  QaCheckStatus,
  QaDomain,
  QaFindingStatus,
  QaKyronRestart,
  QaRun,
  QaRunDetailResponse,
  QaRunStage,
  QaRunTarget,
  QaSeverity,
} from "@/types/api";

type BadgeVariant = "info" | "success" | "warning" | "destructive" | "neutral";

export const DOMAIN_LABELS: Record<QaDomain, string> = {
  cpe: "Stevens CPE",
  "hs-ai": "High-school AI",
};

export const TARGET_LABELS: Record<QaRunTarget, string> = {
  course_setup: "Course setup",
  lesson: "Generated lesson",
};

const STAGES: Record<QaRunStage, { label: string; variant: BadgeVariant }> = {
  queued: { label: "Queued", variant: "neutral" },
  snapshot: { label: "Reading lesson", variant: "info" },
  checking: { label: "Checking", variant: "info" },
  repairing: { label: "Fixing", variant: "info" },
  video: { label: "Generating video", variant: "info" },
  media_check: { label: "Checking video", variant: "info" },
  awaiting_approval: { label: "Awaiting your approval", variant: "warning" },
  passed: { label: "Passed", variant: "success" },
  verified: { label: "Verified", variant: "success" },
  changes_proposed: { label: "Changes proposed", variant: "warning" },
  incomplete: { label: "Incomplete", variant: "warning" },
  escalated: { label: "Needs decision", variant: "warning" },
  blocked: { label: "Blocked", variant: "destructive" },
  error: { label: "Error", variant: "destructive" },
};

const CHECK_STATUSES: Record<QaCheckStatus, { label: string; variant: BadgeVariant }> = {
  pass: { label: "Pass", variant: "success" },
  fail: { label: "Fail", variant: "destructive" },
  needs_review: { label: "Needs review", variant: "warning" },
  not_tested: { label: "Not tested", variant: "warning" },
  not_applicable: { label: "N/A", variant: "neutral" },
};

const FINDING_STATUSES: Record<QaFindingStatus, { label: string; variant: BadgeVariant }> = {
  open: { label: "Open", variant: "warning" },
  escalated: { label: "Needs decision", variant: "warning" },
  accepted: { label: "Accepted", variant: "info" },
  fixed: { label: "Fixed", variant: "success" },
  rejected: { label: "Rejected", variant: "neutral" },
  waived: { label: "Waived", variant: "neutral" },
};

const SEVERITIES: Record<QaSeverity, { label: string; variant: BadgeVariant }> = {
  critical: { label: "Critical", variant: "destructive" },
  major: { label: "Major", variant: "warning" },
  minor: { label: "Minor", variant: "neutral" },
};

export const ACTIVE_STAGES: ReadonlySet<QaRunStage> = new Set([
  "queued",
  "snapshot",
  "checking",
  "repairing",
  "video",
  "media_check",
]);

// A generated Kyron course: QA fixes what it can and nobody decides the
// rest; the QA record lists it. Pasted lessons and course setups still ask
// a person to decide. The server's isKyronLessonRun is the same rule.
export function isKyronLesson(run: Pick<QaRun, "source" | "target">): boolean {
  return run.source === "kyron_mcp" && run.target === "lesson";
}

const NOT_FIXED: { label: string; variant: BadgeVariant } = { label: "Not fixed by QA", variant: "warning" };

export function stageDisplay(stage: QaRunStage, run?: Pick<QaRun, "source" | "target">) {
  return stage === "escalated" && run && isKyronLesson(run) ? NOT_FIXED : STAGES[stage];
}

export function checkStatusDisplay(status: QaCheckStatus) {
  return CHECK_STATUSES[status];
}

export function findingStatusDisplay(status: QaFindingStatus, run?: Pick<QaRun, "source" | "target">) {
  return status === "escalated" && run && isKyronLesson(run) ? NOT_FIXED : FINDING_STATUSES[status];
}

export function severityDisplay(severity: QaSeverity) {
  return SEVERITIES[severity];
}

export function formatDateTime(value: string | null): string {
  return value
    ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
        new Date(value),
      )
    : "—";
}

export function formatTokens(value: number): string {
  return new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

export function messageFromError(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

// What happens next to a check stopped for the Kyron sign-in, said after its
// stop message. Worked out on the server from the current state (is Kyron
// connected since, how long ago it stopped, is there a newer check), so it
// stays true when that changes; empty when there is nothing to add.
export function kyronStopFollowUp(restart: QaKyronRestart | null): string {
  switch (restart) {
    case "on_connect":
      return "QA checks the course again by itself once the admin connects Kyron on the Kyron page.";
    case "starting":
      return "Kyron is connected now, so QA starts the check again by itself within a few minutes.";
    case "replaced":
      return "QA has since started a newer check of this course.";
    case "run_again":
      return "It stopped too long ago to start again by itself: once Kyron is connected, Run QA again checks the course.";
    case null:
      return "";
  }
}

// A finished run's last message, with what happens next when it stopped for
// the Kyron sign-in.
export function finalStageMessage(detail: Pick<QaRunDetailResponse, "run" | "pendingStepCount" | "kyronRestart">): string {
  const followUp =
    detail.run.stopCause === "kyron_sign_in" && detail.pendingStepCount === 0 ? kyronStopFollowUp(detail.kyronRestart) : "";

  return followUp ? `${detail.run.stageMessage} ${followUp}` : detail.run.stageMessage;
}
