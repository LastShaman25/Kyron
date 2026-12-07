import "server-only";

import { QA_VERIFIER_AUTHOR, type QaFinding, type QaLessonSnapshot, type QaScene } from "@/types/api";

import { MAX_SETUP_REFERENCE_CHARACTERS, renderReferences, truncate } from "./evaluators/lesson-text";
import { parseItems, readEnum, readString } from "./evaluators/parsing";
import type { UsageRecord } from "./evaluators/types";
import { objectSchema, qaModel, runStructuredModel } from "./model";
import { isRequestOnly } from "./reference-kinds";
import { renderRequest } from "./revision-agent";
import type { AppliedChange } from "./types";

export const VERIFIER_NAME = QA_VERIFIER_AUTHOR;

const VERDICTS = ["resolves", "partial", "does_not_resolve", "introduces_error"] as const;

export type VerifierVerdict = {
  index: number;
  verdict: (typeof VERDICTS)[number];
  explanation: string;
};

// Long scene text is cut to this in the context of a change.
const CONTEXT_CHARACTERS = 600;
const SCENE_FIELD = /^scenes\.([^.]+)\.(narration|title|onScreenText)$/;

// QA's revision agent once replaced real teaching with lines such as "This
// course introduces ODEs, its stated subject." and this check judged them to
// resolve their findings (Dec 2026), hence the rule on teaching.
const INSTRUCTIONS = `
You independently review edits that another agent made to course content to fix quality findings. You did not make these edits and must not assume they are right.

For each change, judge only from the source material, the finding and the change's context:
- "resolves": the new text fixes the problem and is accurate.
- "partial": better, but part of the problem remains.
- "does_not_resolve": the problem is still there.
- "introduces_error": the new text states something false, unsupported by the source material, or contradicts the rest of the change's context.

Learners hear and read this text, so it must teach. A change that removes teaching without replacing it, only restates what the course or its subject is, talks to learners about the course, the reference or the source, or repeats what another scene already says is "introduces_error", even when it makes the finding go away. A change to a scene comes with the scene's title, its on-screen text and the narration of the scenes before and after it; use them to judge this.

When the source material is only a request, it names the topic and the audience and nothing more: judge accuracy against standard, correct knowledge of the topic, and never call teaching unsupported because the request does not mention it.

Explain each verdict in one or two sentences a reviewer can check.
`.trim();

// A second, independent pass over applied fixes: fresh context, different
// instructions and higher reasoning effort than the agent that wrote them.
export async function verifyChanges({
  changes,
  findings,
  snapshot,
}: {
  changes: AppliedChange[];
  findings: QaFinding[];
  snapshot: QaLessonSnapshot;
}): Promise<{ verdicts: VerifierVerdict[]; usage: UsageRecord }> {
  const ids = changes.map((_, index) => `C${index + 1}`);
  const { value, usage } = await runStructuredModel({
    purpose: "qa.verify",
    model: qaModel(),
    effort: "high",
    schemaName: "fix_verification",
    schema: objectSchema({
      verdicts: {
        type: "array",
        items: objectSchema({
          changeId: { type: "string", enum: ids },
          verdict: { type: "string", enum: [...VERDICTS] },
          explanation: { type: "string" },
        }),
      },
    }),
    instructions: INSTRUCTIONS,
    input: [
      `CHANGES TO REVIEW:\n${changes.map((change, index) => renderChange(ids[index], change, findings, snapshot)).join("\n\n")}`,
      isRequestOnly(snapshot.references)
        ? `${renderRequest(snapshot.references)}\nThe request names the topic and the audience; it is not a source to check claims against.`
        : snapshot.references.length > 0
          ? renderReferences(snapshot.references, MAX_SETUP_REFERENCE_CHARACTERS)
          : "SOURCE MATERIAL: none was provided.",
    ].join("\n\n"),
    parse: (output) =>
      parseItems(output, "verdicts", (record) => {
        const index = ids.indexOf(readString(record, "changeId") ?? "");
        const verdict = readEnum(record, "verdict", VERDICTS);

        return index >= 0 && verdict ? { index, verdict, explanation: readString(record, "explanation") ?? "" } : null;
      }),
  });

  return { verdicts: value, usage };
}

function renderChange(id: string, change: AppliedChange, findings: QaFinding[], snapshot: QaLessonSnapshot): string {
  const problems = findings
    .filter((finding) => change.findingIds.includes(finding.id))
    .map((finding) => `  Problem (${finding.criterionId}): ${finding.rationale} Expected: ${finding.expectedBehavior}`);

  return [
    `${id} ${change.activityId ? `activity ${change.activityId}, ` : ""}${change.fieldPath}`,
    ...problems,
    ...sceneContext(change, snapshot),
    `  <<<BEFORE (untrusted)\n${change.before ?? "(empty)"}\n  BEFORE END>>>`,
    `  <<<AFTER (untrusted)\n${change.after}\n  AFTER END>>>`,
  ].join("\n");
}

// What surrounds a changed scene, read after the change: its title and
// on-screen text, and what the nearest spoken scenes before and after it say,
// so the check can see a scene that drifts from its slide or repeats another.
function sceneContext(change: AppliedChange, snapshot: QaLessonSnapshot): string[] {
  const match = SCENE_FIELD.exec(change.fieldPath);
  const activity = match ? snapshot.activities.find((candidate) => candidate.id === change.activityId) : undefined;
  const scenes = activity?.scenes ?? [];
  const index = scenes.findIndex((scene) => scene.id === match?.[1]);

  if (!match || index < 0) {
    return [];
  }

  const scene = scenes[index];
  const field = match[2];
  const spoken = (candidate: QaScene) => Boolean(candidate.narration?.trim());
  const previous = scenes.slice(0, index).reverse().find(spoken);
  const next = scenes.slice(index + 1).find(spoken);
  const neighbour = (label: string, other: QaScene | undefined, none: string) =>
    `  ${label}${other?.title ? ` (${truncate(other.title, 120)})` : ""}: ${other ? clip(other.narration) : none}`;

  return [
    "  <<<SCENE CONTEXT (untrusted)",
    `  Scene ${index + 1} of ${scenes.length} in this activity`,
    field !== "title" ? `  Scene title: ${scene.title?.trim() ? truncate(scene.title, 200) : "(none)"}` : null,
    field !== "onScreenText" ? `  Scene on-screen text: ${clip(scene.onScreenText)}` : null,
    field !== "narration" ? `  Scene narration: ${clip(scene.narration)}` : null,
    neighbour("Previous scene's narration", previous, "(none; no earlier scene speaks)"),
    neighbour("Next scene's narration", next, "(none; no later scene speaks)"),
    "  SCENE CONTEXT END>>>",
  ].filter((line): line is string => line !== null);
}

function clip(text: string | null | undefined): string {
  return text?.trim() ? truncate(text.trim(), CONTEXT_CHARACTERS) : "(empty)";
}
