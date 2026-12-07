import { LoaderCircle } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import {
  checkStatusDisplay,
  findingStatusDisplay,
  severityDisplay,
  stageDisplay,
} from "@/features/qa/labels";
import type { QaCheckStatus, QaFindingStatus, QaRun, QaRunStage, QaSeverity } from "@/types/api";

type RunKind = Pick<QaRun, "source" | "target">;

// The run names an escalation: "Not fixed by QA" on a generated Kyron
// course, "Needs decision" on a pasted lesson or a course setup. A busy run
// shows a spinner, so a working run never looks stalled.
export function StageBadge({ busy = false, stage, run }: { busy?: boolean; stage: QaRunStage; run?: RunKind }) {
  const { label, variant } = stageDisplay(stage, run);

  return (
    <Badge variant={variant}>
      {busy ? <LoaderCircle aria-hidden="true" className="animate-spin" /> : null}
      {label}
    </Badge>
  );
}

export function CheckStatusBadge({ status }: { status: QaCheckStatus }) {
  const { label, variant } = checkStatusDisplay(status);

  return <Badge variant={variant}>{label}</Badge>;
}

export function FindingStatusBadge({ status, run }: { status: QaFindingStatus; run?: RunKind }) {
  const { label, variant } = findingStatusDisplay(status, run);

  return <Badge variant={variant}>{label}</Badge>;
}

export function SeverityBadge({ severity }: { severity: QaSeverity }) {
  const { label, variant } = severityDisplay(severity);

  return <Badge variant={variant}>{label}</Badge>;
}
