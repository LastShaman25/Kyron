import { describe, expect, it } from "vitest";

import { buildJustFinished, type BuildWatch, watchBuild } from "@/features/drafts/kyron-drafts/build-watch";
import type { DraftStatus } from "@/types/api";

const KYRON_ID = 14859;
const draft = (status: DraftStatus, id = KYRON_ID) => ({ id, status });

// The polls the plan page sees, in order; returns how often it would move on.
function movesOn(polls: Array<ReturnType<typeof draft> | null>, kyronDraftId: number | null = KYRON_ID) {
  let watch: BuildWatch = "unknown";
  let moves = 0;

  for (const poll of polls) {
    const next = watchBuild(watch, poll, kyronDraftId);

    if (buildJustFinished(watch, next)) {
      moves += 1;
    }

    watch = next;
  }

  return moves;
}

describe("moving to Check content & scenes when the build finishes", () => {
  it("never moves when the course was already built", () => {
    expect(movesOn([draft("done")])).toBe(0);
    // The first poll failed (no draft yet), then the built course arrived.
    expect(movesOn([null, draft("done")])).toBe(0);
    // A later poll of the built course, also after a brief error.
    expect(movesOn([draft("done"), null, draft("done"), draft("started"), draft("done")])).toBe(0);
  });

  it("moves once when a build the page watched finishes", () => {
    expect(movesOn([draft("started"), draft("started"), draft("done")])).toBe(1);
    // Later polls of the built course do not move again.
    expect(movesOn([draft("started"), draft("done"), draft("done"), null, draft("done")])).toBe(1);
  });

  it("moves when a build that failed is checked again and turns out built", () => {
    expect(movesOn([draft("error"), draft("done")])).toBe(1);
  });

  it("ignores another Kyron draft, and a page with no Kyron draft", () => {
    expect(movesOn([draft("started", 14000), draft("done", 14000)])).toBe(0);
    expect(movesOn([draft("started", 14000), draft("done")])).toBe(0);
    expect(movesOn([draft("started"), draft("done")], null)).toBe(0);
  });

  it("keeps its state through polls without a draft", () => {
    expect(watchBuild("building", null, KYRON_ID)).toBe("building");
    expect(watchBuild("unknown", null, KYRON_ID)).toBe("unknown");
    expect(watchBuild("built", draft("started"), KYRON_ID)).toBe("built");
  });
});
