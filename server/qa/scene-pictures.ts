import "server-only";

import { createHash } from "node:crypto";

import type { KyronCourseReview } from "@/types/api";

import type { CheckDraft, EvaluationOutput, FindingDraft, UsageRecord } from "./evaluators/types";
import { objectSchema, runStructuredModel } from "./model";
import { isFormatScene } from "./scene-layouts";
import type { PictureCheck } from "./types";

// QA's scene picture check (rubric v5, "Scene pictures have no stray text").
// Kyron draws each scene's picture itself and lets nobody set its prompt; on
// Dec 7, 2026 one picture came back with Kyron's color palette, hex codes and
// all, drawn beside the diagram. Each picture is looked at by the QA model.
// One that shows stray text is redrawn by Kyron once (the one generate flag QA
// sends; not once the course's videos were rendered), and checked again when
// the new picture is in; if it still shows stray text, or cannot be redrawn,
// it is left to a person.

export const PICTURE_CRITERION = "structure.scene-pictures";
const MAX_REDRAWS = 1;
const MAX_FAILURES = 2;
// How long QA waits for Kyron to redraw a picture, looking every usual wait
// for Kyron (QA_VIDEO_POLL_MS, 30 s).
export const REDRAW_TIMEOUT_MS = 10 * 60 * 1000;
// Pictures looked at in one step, all at once (one model call each), and
// redraws looked for in one step: a step stays far inside the time limit.
const PICTURES_PER_STEP = 3;
const REDRAW_LOOKS_PER_STEP = 3;

export type Picture = { bytes: Uint8Array; contentType: string };

// What the step needs from Kyron, passed in so the check can be tested.
export type PictureAccess = {
  read(check: PictureCheck): Promise<Picture | null>;
  // Why a picture with stray text is not redrawn (QA may not write to the
  // course, or its videos were rendered), said on its finding; null when it may be.
  redrawRefusal: string | null;
  // Whether the redraw was asked for (false: the scene is gone).
  redraw(check: PictureCheck): Promise<boolean>;
  inspect(picture: Picture, check: PictureCheck): Promise<{ stray: boolean; description: string; usage: UsageRecord }>;
  // Errors that stop the whole run instead of one picture (Kyron not
  // connected, or its sign-in no longer works): they are passed on.
  stopsRun(error: unknown): boolean;
};

// The pictures to check: every scene with a picture, except the template's
// own opening and closing pages (QA draws those) and scenes whose picture
// Kyron failed to make (the scene setup check reports those).
export function picturesToCheck(review: KyronCourseReview | null | undefined): PictureCheck[] {
  return (review?.activities ?? []).flatMap((activity) =>
    activity.scenes
      .filter((scene) => scene.media.hasPicture && !scene.media.generationFailed && !isFormatScene(scene.title))
      .map((scene) => ({
        activityId: activity.id,
        sceneId: scene.id,
        part: scene.part,
        title: scene.title,
        status: "pending" as const,
        redraws: 0,
        failures: 0,
        problem: null,
        redrawnFrom: null,
        redrawRequestedAt: null,
      })),
  );
}

const OPEN_STATUSES: ReadonlySet<PictureCheck["status"]> = new Set(["pending", "redraw_due", "redrawing"]);

export function picturesSettled(checks: readonly PictureCheck[]): boolean {
  return checks.every((check) => !OPEN_STATUSES.has(check.status));
}

// Only redraws are left to wait for: the next step can come after the usual
// wait for Kyron instead of at once.
export function onlyRedrawsLeft(checks: readonly PictureCheck[]): boolean {
  return checks.some((check) => check.status === "redrawing") && !checks.some((check) => check.status === "pending" || check.status === "redraw_due");
}

// One step, in three parts:
// 1. the redraws saved as due in the last step are asked for, one after
//    another (Kyron locks the whole lesson for each write);
// 2. a few pictures being redrawn are looked for: a different picture is
//    checked again; after REDRAW_TIMEOUT_MS the picture goes to a person;
// 3. up to PICTURES_PER_STEP waiting pictures are checked, at once. One with
//    stray text is saved as due, and its redraw asked for in the next step.
// Returns the checks as they are now, the model usage, and what to note on
// the run. An error that stops the run is passed on.
export async function advancePictureChecks(
  checks: readonly PictureCheck[],
  access: PictureAccess,
  now = Date.now(),
): Promise<{ checks: PictureCheck[]; usage: UsageRecord[]; notes: string[] }> {
  const next = checks.map((check) => ({ ...check }));
  const usage: UsageRecord[] = [];
  const notes: string[] = [];

  for (const check of next.filter((candidate) => candidate.status === "redraw_due")) {
    try {
      if (!(await access.redraw(check))) {
        settle(check, "unchecked", "The scene is no longer in the course.");
        continue;
      }
    } catch (error) {
      if (access.stopsRun(error)) {
        throw error;
      }

      settle(check, "flagged", `${check.problem ?? "It showed stray text."} Kyron could not redraw it (${messageOf(error)}).`);
      continue;
    }

    check.status = "redrawing";
    check.redraws += 1;
    check.redrawRequestedAt = new Date(now).toISOString();
    notes.push(`Asked Kyron to redraw the picture of ${sceneName(check)}: ${check.problem ?? "it showed stray text."}`);
  }

  // A picture read while looking for its redraw, checked in this step.
  const fresh = new Map<PictureCheck, Picture>();
  const redrawing = next
    .filter((check) => check.status === "redrawing")
    .sort((left, right) => (left.redrawRequestedAt ?? "").localeCompare(right.redrawRequestedAt ?? ""));

  await Promise.all(
    redrawing.slice(0, REDRAW_LOOKS_PER_STEP).map(async (check) => {
      try {
        const picture = await access.read(check);

        // Kyron may serve no picture while it draws the new one.
        if (picture && fingerprint(picture) !== check.redrawnFrom) {
          check.status = "pending";
          fresh.set(check, picture);
          return;
        }
      } catch (error) {
        if (access.stopsRun(error)) {
          throw error;
        }
      }
    }),
  );

  for (const check of redrawing) {
    if (check.status === "redrawing" && now - Date.parse(check.redrawRequestedAt ?? "") >= REDRAW_TIMEOUT_MS) {
      settle(check, "flagged", `${check.problem ?? "It showed stray text."} Kyron had not finished redrawing it after 10 minutes.`);
    }
  }

  const due = next.filter((check) => check.status === "pending").slice(0, PICTURES_PER_STEP);

  await Promise.all(
    due.map(async (check) => {
      try {
        const picture = fresh.get(check) ?? (await access.read(check));

        if (!picture) {
          settle(check, "unchecked", "Kyron has no picture for this scene now.");
          return;
        }

        const verdict = await access.inspect(picture, check);

        usage.push(verdict.usage);

        if (!verdict.stray) {
          settle(check, "clean", null);
          return;
        }

        const problem = verdict.description.trim() || "The picture shows stray text.";

        if (check.redraws >= MAX_REDRAWS) {
          settle(check, "flagged", `${problem} It still shows after Kyron redrew the picture once.`);
        } else if (access.redrawRefusal) {
          settle(check, "flagged", `${problem} ${access.redrawRefusal}`);
        } else {
          check.status = "redraw_due";
          check.problem = problem;
          check.redrawnFrom = fingerprint(picture);
        }
      } catch (error) {
        if (access.stopsRun(error)) {
          throw error;
        }

        check.failures += 1;

        if (check.failures >= MAX_FAILURES) {
          settle(check, "unchecked", `The picture could not be checked (${messageOf(error)}).`);
        }
      }
    }),
  );

  return { checks: next, usage, notes };
}

// The check could not finish (its step kept failing): every picture still
// open is not checked, and the results are recorded as they are, so the run
// goes on to the person's check with this criterion not tested.
export function endPictureChecks(checks: readonly PictureCheck[], reason: string): EvaluationOutput & { checksNow: PictureCheck[] } {
  const checksNow = checks.map((check) =>
    OPEN_STATUSES.has(check.status) ? { ...check, status: "unchecked" as const, problem: `The picture check could not finish (${reason}).` } : check,
  );

  return checksNow.length > 0
    ? { ...pictureEvaluation(checksNow), checksNow }
    : {
        checks: [
          { criterionId: PICTURE_CRITERION, evaluator: "pictures", activityId: null, status: "not_tested", summary: `The picture check could not run: ${reason}` },
        ],
        findings: [],
        usage: [],
        checksNow,
      };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "unknown error";
}

// The check's results once every picture is settled: one result per activity
// with pictures, and a finding for each flagged picture, which goes straight
// to a person (no text fix can redraw a picture).
export function pictureEvaluation(checks: readonly PictureCheck[]): EvaluationOutput {
  // A course without pictures passes, so the required check is not left open.
  if (checks.length === 0) {
    return {
      checks: [
        { criterionId: PICTURE_CRITERION, evaluator: "pictures", activityId: null, status: "pass", summary: "The course has no scene pictures to check." },
      ],
      findings: [],
      usage: [],
    };
  }

  const activities = [...new Set(checks.map((check) => check.activityId))];
  const results: CheckDraft[] = activities.map((activityId) => {
    const own = checks.filter((check) => check.activityId === activityId);
    const flagged = own.filter((check) => check.status === "flagged").length;
    const unchecked = own.filter((check) => check.status === "unchecked").length;

    return {
      criterionId: PICTURE_CRITERION,
      evaluator: "pictures",
      activityId,
      status: flagged > 0 ? "fail" : unchecked > 0 ? "not_tested" : "pass",
      summary:
        flagged > 0
          ? `${flagged} of ${own.length} picture(s) show stray text.`
          : unchecked > 0
            ? `${unchecked} of ${own.length} picture(s) could not be checked.`
            : `${own.length} picture(s) checked; no stray text${own.some((check) => check.redraws > 0) ? " after Kyron redrew them" : ""}.`,
    };
  });
  const findings: FindingDraft[] = checks
    .filter((check) => check.status === "flagged")
    .map((check) => ({
      criterionId: PICTURE_CRITERION,
      evaluator: "pictures",
      activityId: check.activityId,
      fieldPath: `scenes.${check.sceneId}.picture`,
      severity: "major",
      observedText: check.problem,
      expectedBehavior: "The scene's picture shows no stray text: no color codes or palettes, prompt text, file names, watermarks or garbled words.",
      rationale: `The picture of ${sceneName(check)} would show learners text that does not belong in the lesson.`,
      evidence: [],
      retest: "Redraw or replace the picture in Kyron Studio, then run QA again.",
      escalationReason:
        check.redraws > 0
          ? "QA had Kyron redraw this picture once; a person redraws or replaces it in Kyron Studio."
          : "QA could not have Kyron redraw this picture; a person redraws or replaces it in Kyron Studio.",
    }));

  return { checks: results, findings, usage: [] };
}

export function describePictureChecks(checks: readonly PictureCheck[]): string {
  const count = (status: PictureCheck["status"]) => checks.filter((check) => check.status === status).length;
  const redrawn = checks.filter((check) => check.redraws > 0 && check.status === "clean").length;

  return `Scene pictures: ${checks.length} checked, ${count("clean")} clean${redrawn > 0 ? ` (${redrawn} after a redraw)` : ""}, ${count("flagged")} left to a person, ${count("unchecked")} not checked.`;
}

const PICTURE_INSTRUCTIONS = [
  "You check one picture from a scene of a course video: a slide shown beside or behind the presenter.",
  "Report text in the picture that does not belong in the lesson: color codes or hex values (such as #2563EB), color palettes or swatches, style or prompt instructions, file names, watermarks, user-interface elements, placeholder text, or garbled and misspelled words.",
  "Labels, titles, axis names, numbers and equations that explain the picture are fine. Judge only what you can see.",
  "If there is such text, say in one short sentence what it is and where it is.",
].join(" ");

const PICTURE_SCHEMA = objectSchema({
  stray_text: { type: "boolean" },
  description: { type: "string" },
});

// Looks at one picture with the QA model.
export async function inspectPicture(
  picture: Picture,
  check: Pick<PictureCheck, "title">,
): Promise<{ stray: boolean; description: string; usage: UsageRecord }> {
  const { value, usage } = await runStructuredModel({
    purpose: "qa.pictures",
    instructions: PICTURE_INSTRUCTIONS,
    input: [
      {
        role: "user",
        content: [
          { type: "input_text", text: `The scene's title: ${check.title ?? "(none)"}` },
          {
            type: "input_image",
            image_url: `data:${picture.contentType};base64,${Buffer.from(picture.bytes).toString("base64")}`,
            detail: "high",
          },
        ],
      },
    ],
    maxOutputTokens: 4_000,
    parse: (raw) => {
      const record = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;

      return record && typeof record.stray_text === "boolean" && typeof record.description === "string"
        ? { stray: record.stray_text, description: record.description.slice(0, 300) }
        : null;
    },
    schema: PICTURE_SCHEMA,
    schemaName: "scene_picture_check",
  });

  return { ...value, usage };
}

function settle(check: PictureCheck, status: PictureCheck["status"], problem: string | null): void {
  check.status = status;
  check.problem = problem;
}

function fingerprint(picture: Picture): string {
  return createHash("sha256").update(picture.bytes).digest("hex");
}

function sceneName(check: Pick<PictureCheck, "title" | "sceneId">): string {
  return check.title ? `"${check.title}"` : `scene ${check.sceneId}`;
}
