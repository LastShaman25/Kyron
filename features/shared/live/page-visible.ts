// Coming back to a tab: running pages catch up at once instead of waiting out
// a timer. Works without a document (tests, the server) by doing nothing.

export type VisibilitySource = {
  readonly hidden: boolean;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
};

// A second return within this long doesn't refetch.
export const RETURN_REFRESH_GUARD_MS = 5_000;

export type WaitEnd = "timer" | "visible" | "aborted";

function documentSource(): VisibilitySource | null {
  return typeof document === "undefined" ? null : document;
}

export function isPageHidden(source: VisibilitySource | null = documentSource()): boolean {
  return source?.hidden ?? false;
}

// Calls back each time the page becomes visible. Returns the unsubscribe.
export function onPageVisible(
  callback: () => void,
  source: VisibilitySource | null = documentSource(),
): () => void {
  if (!source) {
    return () => undefined;
  }

  const listener = () => {
    if (!source.hidden) {
      callback();
    }
  };

  source.addEventListener("visibilitychange", listener);

  return () => source.removeEventListener("visibilitychange", listener);
}

// A pause between polls that also ends when the person comes back to the tab
// or the page goes away, so a return never waits out a long timer.
export function wakeableWait(
  ms: number,
  signal: AbortSignal,
  source: VisibilitySource | null = documentSource(),
): Promise<WaitEnd> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve("aborted");
      return;
    }

    let settled = false;
    let stopWatching: () => void = () => undefined;
    const finish = (end: WaitEnd) => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timer);
      stopWatching();
      signal.removeEventListener("abort", onAbort);
      resolve(end);
    };
    const onAbort = () => finish("aborted");
    const timer = setTimeout(() => finish("timer"), Math.max(0, ms));

    stopWatching = onPageVisible(() => finish("visible"), source);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

// Whether a return should reload: always the first time, then at most once
// per guard period.
export function shouldRefreshOnReturn(
  lastLoadAt: number | null,
  now: number,
  guardMs = RETURN_REFRESH_GUARD_MS,
): boolean {
  return lastLoadAt === null || now - lastLoadAt >= guardMs;
}
