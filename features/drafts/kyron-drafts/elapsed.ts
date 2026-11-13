// Shown while Kyron builds a draft, so a long build doesn't look stuck.
export const GENERATING_HINT =
  "Kyron usually takes a few minutes; larger lessons can take over an hour. You can close this page — the site keeps checking every minute.";

// How long Kyron has been building the draft, as of the last status check.
export function generatingElapsedLabel(startedAt: string, checkedAt: Date): string | null {
  const started = Date.parse(startedAt);

  if (!Number.isFinite(started)) {
    return null;
  }

  const minutes = Math.max(0, Math.floor((checkedAt.getTime() - started) / 60_000));

  if (minutes < 1) {
    return "under a minute so far";
  }

  if (minutes < 60) {
    return `${minutes} min so far`;
  }

  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;

  return rest > 0 ? `${hours} h ${rest} min so far` : `${hours} h so far`;
}
