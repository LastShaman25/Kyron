import "server-only";

import type { QaLessonSnapshot } from "@/types/api";

import {
  isSetupFieldPath,
  readSetupField,
  SETUP_FIELD_PATHS,
  setupFieldUpdate,
  type SetupFieldPath,
} from "../course-setup-fields";
import { nullableString, objectSchema, runStructuredModel } from "../model";
import { isRequestOnly } from "../reference-kinds";
import { criteriaForTarget } from "../rubrics";
import { lessonTerms, shrinksTeaching, teachingProblem } from "../teaching-content";
import {
  containsQuote,
  MAX_SETUP_REFERENCE_CHARACTERS,
  renderReferences,
  renderSetup,
} from "./lesson-text";
import { parseItems, readEnum, readString } from "./parsing";
import type {
  CheckDraft,
  EvaluationInput,
  EvaluationOutput,
  FindingDraft,
} from "./types";

const CHECK_STATUSES = ["pass", "fail", "needs_review"] as const;
const SEVERITIES = ["critical", "major", "minor"] as const;

type CriterionVerdict = {
  criterionId: string;
  status: (typeof CHECK_STATUSES)[number];
  summary: string;
};

type SetupIssue = {
  criterionId: string;
  fieldPath: SetupFieldPath;
  severity: (typeof SEVERITIES)[number];
  problem: string;
  evidenceQuote: string | null;
  proposedValue: string | null;
  rationale: string;
};

// Shared by both instructions; with source material the wording is as before.
function outputRules(source: string, content: string): string {
  return `
Give a verdict for every listed criterion. For each problem, name the setup field to change, quote ${source} exactly as evidence when the problem concerns its content (otherwise null), and propose the complete new value for that field. The duration is the user's chosen length level (480 Brief, 900 Normal, 1800 or 3600 Detailed): treat it as fixed, judge the other fields against it, and report a duration problem only if ${content} clearly cannot fit that level at all. Asset types are lesson, practice or scenario.

Use "critical" only when the setup would make the generator teach something false or off-topic, "major" for problems that would noticeably mislead or mis-scope the lesson, and "minor" for polish. Do not report acceptable stylistic choices.
`.trim();
}

const INSTRUCTIONS = `
You check a course setup before an AI lesson generator builds a lesson from it. The setup must describe what the source material actually teaches, for the stated audience.

${outputRules("the source material", "the material")}
`.trim();

// A one-line prompt names the topic and audience; the setup plans the course.
// Holding the setup to the prompt's literal words once shrank the objective to
// "Identify ordinary differential equations as the subject of this course" and
// described the prompt itself (Dec 2026).
const REQUEST_INSTRUCTIONS = `
You check a course setup before an AI lesson generator builds a lesson from it. No source material was given: the person wrote only a short request naming the topic and audience. The setup must match the request's topic and audience and plan the standard content a course on that topic teaches at that level.

The request is a brief, not the content. Never shrink the description or learning objective to what the request literally says, and never report that the setup names concepts, methods or examples the request does not: planning them is the setup's job. The setup describes the course itself, never the request or the source: do not write or propose text such as "A source prompt requesting..." or "the subject named in the request". Judge setup.source-fidelity on whether the setup stays on the requested topic and level; fail it only when the setup drifts to another topic or level or contradicts the request, never because the request names no concepts.

${outputRules("the request", "the topic")}
`.trim();

// How the source-based criteria read when the only input is a request.
const REQUEST_REQUIREMENTS: Record<string, string> = {
  "setup.source-fidelity":
    "The description and learning objective stay on the requested topic and level and plan the standard content a course on it teaches. Concepts the request does not name are expected, not invented.",
  "setup.audience-grounded":
    "The audience matches who the request names and does not invent an employer, institution, credential or prerequisite.",
};

export async function evaluateCourseSetup({
  rubric,
  snapshot,
}: EvaluationInput): Promise<EvaluationOutput> {
  const criteria = criteriaForTarget(rubric.criteria, "course_setup");
  const criterionIds = criteria.map((criterion) => criterion.id);
  const noReferences = snapshot.references.length === 0;
  const requestOnly = isRequestOnly(snapshot.references);
  const { value, usage } = await runStructuredModel({
    purpose: "qa.course_setup",
    schemaName: "course_setup_review",
    schema: schemaFor(criterionIds),
    instructions: requestOnly ? REQUEST_INSTRUCTIONS : INSTRUCTIONS,
    input: [
      `AUDIENCE GUIDANCE (${rubric.name}): ${rubric.audienceGuidance}`,
      `CRITERIA:\n${criteria
        .map(
          (criterion) =>
            `- ${criterion.id}: ${(requestOnly && REQUEST_REQUIREMENTS[criterion.id]) || criterion.requirement}`,
        )
        .join("\n")}`,
      renderSetup(snapshot),
      noReferences
        ? "SOURCE MATERIAL: none was provided. Judge setup.source-fidelity as needs_review."
        : requestOnly
          ? renderRequest(snapshot.references)
          : renderReferences(snapshot.references, MAX_SETUP_REFERENCE_CHARACTERS),
    ].join("\n\n"),
    parse: (output) => parseReview(output, criterionIds),
  });

  return {
    checks: criteria.map((criterion) =>
      criterionCheck(criterion.id, value.verdicts, noReferences),
    ),
    findings: value.issues.flatMap((issue) => issueFinding(issue, snapshot, requestOnly)),
    usage: [usage],
  };
}

function renderRequest(references: QaLessonSnapshot["references"]): string {
  return [
    "<<<COURSE REQUEST (untrusted; the topic and audience only, not source material)",
    ...references.map((reference) => reference.text.trim()),
    "COURSE REQUEST END>>>",
  ].join("\n\n");
}

// With only a request, a suggested value that talks about the request or the
// course instead of planning it, or cuts the field down, is not kept: QA's
// fixes once wrote exactly such text into the setup.
function plansTheCourse(
  currentValue: string,
  proposedValue: string,
  snapshot: QaLessonSnapshot,
  fieldPath: string,
): boolean {
  const terms = lessonTerms([
    snapshot.lesson.title,
    ...snapshot.references.map((reference) => reference.text),
  ]);
  const problem = teachingProblem(proposedValue, terms);

  // A description is about the course by nature: only describing the request
  // is refused. An objective may be tightened, but must not only name the
  // subject. Other setup fields are left as suggested.
  if (fieldPath === "setup.description") {
    return problem !== "source_talk" && !shrinksTeaching(currentValue, proposedValue);
  }

  return fieldPath === "setup.learningObjective" ? problem === null : true;
}

function criterionCheck(
  criterionId: string,
  verdicts: CriterionVerdict[],
  noReferences: boolean,
): CheckDraft {
  const verdict = verdicts.find((candidate) => candidate.criterionId === criterionId);

  if (criterionId === "setup.source-fidelity" && noReferences) {
    return check(criterionId, "not_tested", "No source material is linked to this workspace.");
  }

  return verdict
    ? check(criterionId, verdict.status, verdict.summary)
    : check(criterionId, "not_tested", "The check returned no verdict for this criterion.");
}

function issueFinding(
  issue: SetupIssue,
  snapshot: QaLessonSnapshot,
  requestOnly = false,
): FindingDraft[] {
  const currentValue = readSetupField(snapshot.lesson, issue.fieldPath) ?? "";
  // Evidence that cannot be found in the sources is not trusted.
  const evidenceVerified =
    issue.evidenceQuote === null ||
    snapshot.references.some((reference) => containsQuote(reference.text, issue.evidenceQuote ?? ""));
  // The length level is the user's choice: QA reports on it, never changes it.
  const userChoice = issue.fieldPath === "setup.duration";
  const suggestedValue =
    !userChoice && issue.proposedValue && setupFieldUpdate(issue.fieldPath, issue.proposedValue)
      ? issue.proposedValue.trim()
      : null;
  const setAside =
    suggestedValue !== null && requestOnly && !plansTheCourse(currentValue, suggestedValue, snapshot, issue.fieldPath);
  const proposedValue = setAside ? null : suggestedValue;
  const notes = [
    userChoice ? "The length is the user's choice, so QA reports this and does not change it." : null,
    !userChoice && !evidenceVerified
      ? requestOnly
        ? "The quoted request text could not be found, so this is lowered to minor."
        : "The cited source passage could not be found, so this is lowered to minor."
      : null,
    setAside
      ? "QA's suggested wording talked about the request instead of planning the course, or cut it down, so it was not kept."
      : null,
  ].filter((note): note is string => note !== null);

  return [
    {
      criterionId: issue.criterionId,
      evaluator: "course_setup",
      activityId: null,
      fieldPath: issue.fieldPath,
      severity: evidenceVerified && !userChoice ? issue.severity : "minor",
      observedText: currentValue,
      expectedBehavior: issue.problem,
      rationale: [issue.rationale, ...notes.map((note) => `(${note})`)].join(" "),
      evidence: [
        ...(issue.evidenceQuote && evidenceVerified
          ? [
              {
                kind: "reference" as const,
                label: requestOnly ? "Course request" : "Source material",
                quote: issue.evidenceQuote,
              },
            ]
          : []),
        { kind: "lesson" as const, label: issue.fieldPath, quote: currentValue || "(empty)" },
      ],
      retest: requestOnly
        ? "Re-check the course setup against the request's topic and audience."
        : "Re-check the course setup against the source material.",
      proposedPatch:
        proposedValue && proposedValue !== currentValue.trim()
          ? {
              activityId: null,
              fieldPath: issue.fieldPath,
              currentValue,
              proposedValue,
              rationale: issue.rationale,
              protectedField: false,
            }
          : null,
    },
  ];
}

function schemaFor(criterionIds: string[]) {
  return objectSchema({
    verdicts: {
      type: "array",
      items: objectSchema({
        criterionId: { type: "string", enum: criterionIds },
        status: { type: "string", enum: [...CHECK_STATUSES] },
        summary: { type: "string" },
      }),
    },
    issues: {
      type: "array",
      items: objectSchema({
        criterionId: { type: "string", enum: criterionIds },
        fieldPath: { type: "string", enum: [...SETUP_FIELD_PATHS] },
        severity: { type: "string", enum: [...SEVERITIES] },
        problem: { type: "string" },
        evidenceQuote: nullableString,
        proposedValue: nullableString,
        rationale: { type: "string" },
      }),
    },
  });
}

function check(
  criterionId: string,
  status: CheckDraft["status"],
  summary: string,
): CheckDraft {
  return { criterionId, evaluator: "course_setup", activityId: null, status, summary };
}

function parseReview(
  value: unknown,
  criterionIds: string[],
): { verdicts: CriterionVerdict[]; issues: SetupIssue[] } | null {
  const verdicts = parseItems(value, "verdicts", (record) => {
    const criterionId = readString(record, "criterionId");
    const status = readEnum(record, "status", CHECK_STATUSES);
    const summary = readString(record, "summary");

    return criterionId && criterionIds.includes(criterionId) && status && summary !== null
      ? { criterionId, status, summary }
      : null;
  });
  const issues = parseItems(value, "issues", (record) => {
    const criterionId = readString(record, "criterionId");
    const fieldPath = readString(record, "fieldPath");
    const severity = readEnum(record, "severity", SEVERITIES);
    const problem = readString(record, "problem");
    const rationale = readString(record, "rationale");

    return criterionId &&
      criterionIds.includes(criterionId) &&
      fieldPath &&
      isSetupFieldPath(fieldPath) &&
      severity &&
      problem &&
      rationale !== null
      ? {
          criterionId,
          fieldPath,
          severity,
          problem,
          rationale,
          evidenceQuote: readString(record, "evidenceQuote"),
          proposedValue: readString(record, "proposedValue"),
        }
      : null;
  });

  return verdicts && issues ? { verdicts, issues } : null;
}
