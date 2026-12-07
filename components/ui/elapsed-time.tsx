"use client";

import { useNow } from "@/features/shared/live/use-live";
import { elapsedSince, formatAgo, formatElapsed, formatUntil } from "@/lib/elapsed";
import { cn } from "@/lib/utils";

type Moment = string | number | Date;

// Live times for running work. Each is a timer (role="timer"), which screen
// readers don't announce on every tick; the exact moment is in the tooltip.

function exactTime(moment: Moment): string {
  const date = moment instanceof Date ? moment : new Date(moment);

  return Number.isNaN(date.getTime())
    ? ""
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" }).format(date);
}

function toMs(moment: Moment): number {
  return moment instanceof Date ? moment.getTime() : typeof moment === "number" ? moment : Date.parse(moment);
}

// "3m 12s", counting up from `since`.
export function ElapsedTime({ className, since }: { className?: string; since: Moment | null | undefined }) {
  const now = useNow();
  const elapsed = since === null || since === undefined || now === null ? null : elapsedSince(since, now);

  if (elapsed === null || since === null || since === undefined) {
    return null;
  }

  return (
    <span className={cn("tabular-nums", className)} role="timer" title={`Since ${exactTime(since)}`}>
      {formatElapsed(elapsed)}
    </span>
  );
}

// "12s ago", counting up from `at`.
export function TimeAgo({ at, className }: { at: Moment | null | undefined; className?: string }) {
  const now = useNow();
  const elapsed = at === null || at === undefined || now === null ? null : elapsedSince(at, now);

  if (elapsed === null || at === null || at === undefined) {
    return null;
  }

  return (
    <span className={cn("tabular-nums", className)} role="timer" title={exactTime(at)}>
      {formatAgo(elapsed)}
    </span>
  );
}

// "in 22s", counting down to `at`.
export function TimeUntil({ at, className }: { at: Moment | null | undefined; className?: string }) {
  const now = useNow();

  if (at === null || at === undefined || now === null) {
    return null;
  }

  const target = toMs(at);

  if (!Number.isFinite(target)) {
    return null;
  }

  return (
    <span className={cn("tabular-nums", className)} role="timer" title={exactTime(at)}>
      {formatUntil(target - now)}
    </span>
  );
}
