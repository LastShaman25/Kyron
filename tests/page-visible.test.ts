import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  onPageVisible,
  RETURN_REFRESH_GUARD_MS,
  shouldRefreshOnReturn,
  type VisibilitySource,
  wakeableWait,
} from "@/features/shared/live/page-visible";

// A stand-in for document: hidden or visible, with visibilitychange listeners.
function fakePage(hidden = true) {
  const listeners = new Set<() => void>();
  const page = {
    hidden,
    addEventListener: vi.fn((_type: "visibilitychange", listener: () => void) => {
      listeners.add(listener);
    }),
    removeEventListener: vi.fn((_type: "visibilitychange", listener: () => void) => {
      listeners.delete(listener);
    }),
    show() {
      page.hidden = false;
      listeners.forEach((listener) => listener());
    },
    hide() {
      page.hidden = true;
      listeners.forEach((listener) => listener());
    },
    listenerCount: () => listeners.size,
  };

  return page satisfies VisibilitySource;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a wait between polls", () => {
  it("ends on its timer", async () => {
    const page = fakePage(false);
    const waiting = wakeableWait(30_000, new AbortController().signal, page);

    await vi.advanceTimersByTimeAsync(29_999);
    expect(page.listenerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);

    await expect(waiting).resolves.toBe("timer");
    expect(page.listenerCount()).toBe(0);
  });

  it("ends the moment the person comes back to the tab", async () => {
    const page = fakePage(true);
    const waiting = wakeableWait(60_000, new AbortController().signal, page);

    // Hiding again is not a return.
    page.hide();
    await vi.advanceTimersByTimeAsync(5_000);
    page.show();

    await expect(waiting).resolves.toBe("visible");
    expect(page.listenerCount()).toBe(0);
    // The timer is cleared too: nothing fires later.
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ends when the page goes away, and at once if it already has", async () => {
    const page = fakePage(true);
    const controller = new AbortController();
    const waiting = wakeableWait(60_000, controller.signal, page);

    controller.abort();

    await expect(waiting).resolves.toBe("aborted");
    expect(page.listenerCount()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    await expect(wakeableWait(60_000, controller.signal, page)).resolves.toBe("aborted");
    expect(page.addEventListener).toHaveBeenCalledTimes(1);
  });

  it("still waits without a page, as on the server", async () => {
    const waiting = wakeableWait(1_000, new AbortController().signal, null);

    await vi.advanceTimersByTimeAsync(1_000);
    await expect(waiting).resolves.toBe("timer");
  });
});

describe("coming back to the tab", () => {
  it("calls back only on a return, until unsubscribed", () => {
    const page = fakePage(true);
    const callback = vi.fn();
    const stop = onPageVisible(callback, page);

    page.hide();
    expect(callback).not.toHaveBeenCalled();
    page.show();
    expect(callback).toHaveBeenCalledTimes(1);

    stop();
    page.show();
    expect(callback).toHaveBeenCalledTimes(1);
    expect(page.listenerCount()).toBe(0);
  });

  it("reloads on the first return, then at most once per guard period", () => {
    const now = Date.parse("2026-12-07T10:00:00Z");

    expect(shouldRefreshOnReturn(null, now)).toBe(true);
    expect(shouldRefreshOnReturn(now - 1_000, now)).toBe(false);
    expect(shouldRefreshOnReturn(now - RETURN_REFRESH_GUARD_MS, now)).toBe(true);
    expect(shouldRefreshOnReturn(now - 60_000, now)).toBe(true);
  });
});
