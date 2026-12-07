import { describe, expect, it } from "vitest";

import { elapsedSince, formatAgo, formatElapsed, formatUntil } from "@/lib/elapsed";

const start = Date.parse("2026-12-07T10:00:00Z");

describe("live durations", () => {
  it("counts seconds, then minutes and seconds, then hours and minutes", () => {
    expect(formatElapsed(0)).toBe("0s");
    expect(formatElapsed(8_400)).toBe("8s");
    expect(formatElapsed(59_999)).toBe("59s");
    expect(formatElapsed(60_000)).toBe("1m 00s");
    expect(formatElapsed(192_000)).toBe("3m 12s");
    expect(formatElapsed(3_599_000)).toBe("59m 59s");
    expect(formatElapsed(3_600_000)).toBe("1h 00m");
    expect(formatElapsed(3_840_000)).toBe("1h 04m");
    expect(formatElapsed(26 * 3_600_000)).toBe("26h 00m");
  });

  it("measures from a time string, a number or a date", () => {
    expect(elapsedSince("2026-12-07T10:00:00Z", start + 42_000)).toBe(42_000);
    expect(elapsedSince(start, start + 1_000)).toBe(1_000);
    expect(elapsedSince(new Date(start), start + 2_000)).toBe(2_000);
  });

  it("shows 0 when this clock is a little behind the server, and nothing for a bad date", () => {
    expect(elapsedSince("2026-12-07T10:00:05Z", start)).toBe(0);
    expect(elapsedSince("not a date", start)).toBeNull();
    expect(elapsedSince(Number.NaN, start)).toBeNull();
  });

  it("says how long ago, starting with just now", () => {
    expect(formatAgo(0)).toBe("just now");
    expect(formatAgo(4_999)).toBe("just now");
    expect(formatAgo(12_000)).toBe("12s ago");
    expect(formatAgo(180_000)).toBe("3m ago");
    expect(formatAgo(2 * 3_600_000 + 5 * 60_000)).toBe("2h 05m ago");
    expect(formatAgo(-3_000)).toBe("just now");
  });

  it("counts down to the next check, rounding up so it never shows 0s early", () => {
    expect(formatUntil(22_000)).toBe("in 22s");
    expect(formatUntil(21_100)).toBe("in 22s");
    expect(formatUntil(90_000)).toBe("in 1m 30s");
    expect(formatUntil(0)).toBe("any moment now");
    expect(formatUntil(-5_000)).toBe("any moment now");
  });
});
