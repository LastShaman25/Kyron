// Live durations for running work: "8s", "3m 12s", "1h 04m". Pure, so the
// pages and the tests share one wording.

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

// How long since a moment, in milliseconds. A clock a little ahead of the
// server gives 0 instead of a negative time; a bad date gives null.
export function elapsedSince(since: string | number | Date, now: number): number | null {
  const start = since instanceof Date ? since.getTime() : typeof since === "number" ? since : Date.parse(since);

  if (!Number.isFinite(start) || !Number.isFinite(now)) {
    return null;
  }

  return Math.max(0, now - start);
}

export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / SECOND));
  const hours = Math.floor(total / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const seconds = total % 60;

  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  }

  if (minutes > 0) {
    return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  }

  return `${seconds}s`;
}

// "just now" for the first few seconds, then "12s ago", "3m ago", "2h 05m ago".
export function formatAgo(ms: number): string {
  const safe = Math.max(0, ms);

  if (safe < 5 * SECOND) {
    return "just now";
  }

  if (safe < MINUTE) {
    return `${Math.floor(safe / SECOND)}s ago`;
  }

  if (safe < HOUR) {
    return `${Math.floor(safe / MINUTE)}m ago`;
  }

  return `${formatElapsed(safe)} ago`;
}

// Time until a moment: "in 22s", or "any moment now" once it is due.
export function formatUntil(ms: number): string {
  return ms <= 0 ? "any moment now" : `in ${formatElapsed(ms + SECOND - 1)}`;
}
