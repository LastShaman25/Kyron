import type { ProductionJob, QaMediaCheck, QaRun, QaStepKind } from "@/types/api";

// Where running work is happening right now, so a status never leaves the
// person guessing whether Kyron or this app (Course Studio) is busy, or
// whether it is waiting for them.

export type WorkPlace = "kyron" | "studio" | "person";

export type WorkLocationInfo = {
  place: WorkPlace;
  // What that place is doing, when it helps, e.g. "reading the course from Kyron".
  note: string | null;
};

export const WORK_PLACE_LABELS: Record<WorkPlace, string> = {
  kyron: "In Kyron",
  studio: "In Course Studio",
  person: "Your turn",
};

function at(place: WorkPlace, note: string | null = null): WorkLocationInfo {
  return { place, note };
}

// What a step's wording depends on: a Kyron lesson run reads from and writes
// to Kyron; a setup run and a pasted lesson stay inside Course Studio.
export type QaPlaceRun = Pick<QaRun, "source"> & {
  target?: QaRun["target"];
  media?: Pick<QaMediaCheck, "source"> | null;
};

// One QA step.
export function qaStepLocation(step: QaStepKind, run: QaPlaceRun): WorkLocationInfo {
  const kyronLesson = run.source === "kyron_mcp";
  const setup = run.target === "course_setup" || run.source === "workspace_setup";
  const subject = setup ? "the course setup" : "the lesson";

  switch (step) {
    case "snapshot":
      return at("studio", kyronLesson ? "reading the course from Kyron" : `reading ${subject}`);
    case "check":
      return at("studio", "running the quality checks");
    case "decide":
      return at("studio", "deciding what to fix");
    case "revise":
      return at("studio", kyronLesson ? "saving fixes in Kyron" : `fixing ${subject}`);
    case "verify":
      return at("studio", "checking the fixes");
    case "recheck":
      return at("studio", "re-checking the fixed content");
    case "video_request":
      return at("studio", "asking Kyron to render the videos");
    case "video_poll":
      return at("kyron", "rendering the videos");
    case "media_check":
      return at(
        "studio",
        run.media?.source === "upload"
          ? "checking the uploaded video's narration"
          : kyronLesson
            ? "checking the narration with Kyron's captions"
            : "checking the video's narration",
      );
    case "finalize":
      return at("studio", "finishing the check");
    case "pictures":
      return at("studio", "checking the scene pictures");
  }
}

export type QaRunPlaceFields = QaPlaceRun &
  Pick<QaRun, "stage"> & {
    currentStep?: QaStepKind | null;
  };

// A whole QA run: its current step while it works, the person while it waits
// for an approval or a decision, and nothing once it has finished. On a
// generated Kyron lesson nobody decides escalated findings: they are only
// what QA could not fix, so that run is simply done.
export function qaRunLocation(run: QaRunPlaceFields): WorkLocationInfo | null {
  if (run.currentStep) {
    return qaStepLocation(run.currentStep, run);
  }

  switch (run.stage) {
    case "queued":
      return at("studio", "waiting to start");
    case "awaiting_approval":
      return at("person", "check the content and scenes, then approve");
    case "escalated":
      return run.source === "kyron_mcp" && run.target !== "course_setup"
        ? null
        : at("person", "decide the escalated findings");
    case "changes_proposed":
      return at("person", "review the proposed changes");
    default:
      return null;
  }
}

export type DraftWorkPhase = "drafting_plan" | "checking_plan" | "submitting" | "building" | "starting_qa";

// The steps before QA: the plan is drafted and checked here, sent to Kyron,
// and built there.
export function draftWorkLocation(phase: DraftWorkPhase): WorkLocationInfo {
  switch (phase) {
    case "drafting_plan":
      return at("studio", "drafting and checking the plan");
    case "checking_plan":
      return at("studio", "checking the plan");
    case "submitting":
      return at("studio", "checking the plan, then sending it to Kyron");
    case "building":
      return at("kyron", "building the course");
    case "starting_qa":
      return at("studio", "starting the quality check");
  }
}

// What the Production page says after Kyron finished, before the lesson check
// exists. Shared with the server so the row can tell it from a build.
export const LESSON_CHECK_WAITING_MESSAGE = "Waiting for the lesson check to start.";

// A Production page row. What a person still has to do (needs) decides
// "Your turn"; otherwise the stage says who is working. A finished course,
// or one whose QA could not fix everything with nobody to decide, gets none.
export function productionJobLocation(
  job: Pick<ProductionJob, "stage" | "needs" | "stageMessage" | "currentStep">,
): WorkLocationInfo | null {
  const need = job.needs[0];
  const step = job.currentStep;

  // A working check names its own step: asking Kyron to render and checking
  // the narration happen here; only the render itself is in Kyron.
  if (step && (job.stage === "setup" || job.stage === "lesson_qa" || job.stage === "video")) {
    return qaStepLocation(step.kind, {
      source: step.source,
      target: step.target,
      media: step.mediaSource ? { source: step.mediaSource } : null,
    });
  }

  switch (job.stage) {
    case "ready":
      return null;
    case "generating":
      return job.stageMessage === LESSON_CHECK_WAITING_MESSAGE
        ? at("studio", "starting the quality check")
        : at("kyron", "building the course");
    case "video":
      return at("kyron", "rendering the videos");
    case "setup":
      return need ? at("person", lowerFirst(need)) : at("studio", "checking the course setup");
    case "lesson_qa":
      return at("studio", "checking the generated course");
    case "approval":
    case "review":
    case "blocked":
      return need
        ? at("person", lowerFirst(need))
        : job.stage === "review"
          ? null
          : at("person", "something needs your attention");
  }
}

// When a Production row's current stage began, in its current place: the
// first of the latest run of events with this stage and place. An event is
// also added whenever the message changes (each QA step), so the last event
// alone would restart the clock at every step. Events saved before places
// were recorded count as the same place.
export function productionStageStartedAt(
  job: Pick<ProductionJob, "events" | "stage" | "updatedAt" | "needs" | "stageMessage" | "currentStep">,
): string {
  const place = productionJobLocation(job)?.place ?? null;
  let startedAt: string | null = null;

  for (let index = job.events.length - 1; index >= 0; index -= 1) {
    const event = job.events[index];

    if (event.stage !== job.stage || (event.place !== undefined && event.place !== place)) {
      break;
    }

    startedAt = event.at;
  }

  return startedAt ?? job.updatedAt;
}

function lowerFirst(text: string): string {
  return text.length > 1 && text[1] !== text[1].toUpperCase() ? text[0].toLowerCase() + text.slice(1) : text;
}
