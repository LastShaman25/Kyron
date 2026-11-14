import type { Draft } from "@/types/api";

// What the plan page has seen of Kyron's build, so it moves the person to
// "Check content & scenes" when the build they were watching finishes, and
// never when they open a course that was already built.
//   unknown:       nothing seen yet
//   already_built: the first answer was a built course (stays so)
//   building:      Kyron was building, or had failed, while the page was open
//   built:         a build the page watched finished (stays so)
export type BuildWatch = "unknown" | "already_built" | "building" | "built";

// The draft's own status, not the polling phase: a brief request error also
// reads as "generating" while the last draft is kept. A draft of another
// Kyron id (the polling state is kept when the id changes) changes nothing.
export function watchBuild(
  watch: BuildWatch,
  draft: Pick<Draft, "id" | "status"> | null,
  kyronDraftId: number | null,
): BuildWatch {
  if (!draft || kyronDraftId === null || draft.id !== kyronDraftId) {
    return watch;
  }

  if (watch === "already_built" || watch === "built") {
    return watch;
  }

  if (draft.status === "done") {
    return watch === "building" ? "built" : "already_built";
  }

  return "building";
}

export function buildJustFinished(previous: BuildWatch, next: BuildWatch): boolean {
  return previous === "building" && next === "built";
}
