"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";

import { onPageVisible } from "@/features/shared/live/page-visible";

// One shared one-second clock for every running timer on the page. It ticks
// only while something shows a timer and the tab is visible, and jumps to the
// right second the moment the person comes back.

const TICK_MS = 1_000;
const listeners = new Set<() => void>();
let now = 0;
let timer: ReturnType<typeof setInterval> | null = null;

function notify() {
  now = Date.now();

  for (const listener of listeners) {
    listener();
  }
}

function start() {
  if (timer === null && !document.hidden) {
    notify();
    timer = setInterval(notify, TICK_MS);
  }
}

function stop() {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
}

function handleVisibility() {
  if (document.hidden) {
    stop();
  } else {
    start();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  if (listeners.size === 1) {
    document.addEventListener("visibilitychange", handleVisibility);
    start();
  }

  return () => {
    listeners.delete(listener);

    if (listeners.size === 0) {
      stop();
      document.removeEventListener("visibilitychange", handleVisibility);
    }
  };
}

// While the clock is stopped, read the current second: the same value within
// a second, so React sees a stable snapshot.
function getSnapshot(): number {
  if (timer === null) {
    now = Math.floor(Date.now() / TICK_MS) * TICK_MS;
  }

  return now;
}

// Null while the server renders and during hydration, so the text the server
// sent never disagrees with the browser's clock.
function getServerSnapshot(): number | null {
  return null;
}

export function useNow(): number | null {
  return useSyncExternalStore<number | null>(subscribe, getSnapshot, getServerSnapshot);
}

// Runs the latest callback each time the page becomes visible again.
export function useOnPageVisible(callback: () => void, enabled = true): void {
  const latest = useRef(callback);

  useEffect(() => {
    latest.current = callback;
  });

  useEffect(() => {
    if (!enabled) {
      return;
    }

    return onPageVisible(() => latest.current());
  }, [enabled]);
}
