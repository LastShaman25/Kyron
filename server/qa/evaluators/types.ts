import type {
  QaCheckResult,
  QaFinding,
  QaLengthReport,
  QaLessonSnapshot,
  QaRubricPack,
} from "@/types/api";

export type UsageRecord = {
  purpose: string;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
};

export type CheckDraft = Pick<
  QaCheckResult,
  "criterionId" | "evaluator" | "activityId" | "status" | "summary"
>;

export type FindingDraft = Pick<
  QaFinding,
  | "criterionId"
  | "evaluator"
  | "activityId"
  | "fieldPath"
  | "severity"
  | "observedText"
  | "expectedBehavior"
  | "rationale"
  | "evidence"
  | "retest"
> & {
  proposedPatch?: QaFinding["proposedPatch"];
  // Set when no QA fix can address the finding (for example a scene with no
  // picture): it goes straight to a person, with this reason.
  escalationReason?: string;
};

export type EvaluationInput = {
  snapshot: QaLessonSnapshot;
  rubric: QaRubricPack;
  // Limits model evaluators to these activities after a repair; null means all.
  activityIds: string[] | null;
};

export type EvaluationOutput = {
  checks: CheckDraft[];
  findings: FindingDraft[];
  usage: UsageRecord[];
  // Set by the length check; saved on the run for the module report.
  lengths?: QaLengthReport;
};
