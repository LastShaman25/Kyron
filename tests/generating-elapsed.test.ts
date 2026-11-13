import { describe, expect, it } from "vitest";

import { generatingElapsedLabel } from "@/features/drafts/kyron-drafts/elapsed";

const started = "2026-11-13T06:20:25.000Z";
const after = (minutes: number) => new Date(Date.parse(started) + minutes * 60_000);

describe("how long Kyron has been generating", () => {
  it("counts minutes, then hours and minutes", () => {
    expect(generatingElapsedLabel(started, after(0.5))).toBe("under a minute so far");
    expect(generatingElapsedLabel(started, after(3))).toBe("3 min so far");
    expect(generatingElapsedLabel(started, after(65))).toBe("1 h 5 min so far");
    expect(generatingElapsedLabel(started, after(120))).toBe("2 h so far");
  });

  it("handles a clock behind the start and a missing start time", () => {
    expect(generatingElapsedLabel(started, after(-2))).toBe("under a minute so far");
    expect(generatingElapsedLabel("not a date", after(3))).toBeNull();
  });
});
