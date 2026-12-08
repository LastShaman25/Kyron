"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { getRenderedVideos } from "@/features/qa/api";
import { messageFromError } from "@/features/qa/labels";
import { isPageHidden, shouldRefreshOnReturn } from "@/features/shared/live/page-visible";
import { useOnPageVisible } from "@/features/shared/live/use-live";
import type { QaRenderedVideo } from "@/types/api";

export type RenderedVideosState =
  | { status: "loading" }
  | { status: "ready"; videos: QaRenderedVideo[] }
  | { status: "error"; message: string };

// While a video still renders in Kyron, the list is read again after these
// pauses, the last one repeating (each read of it reads the course from
// Kyron, which allows about 22 reads a minute for the whole app), never
// while the tab is hidden, and when the person comes back to the tab.
const REFRESH_DELAYS_MS = [60_000, 120_000, 300_000];

// The rendered videos of a run's approved course. Listing them reads every
// activity from Kyron, so they are fetched once per render and its result
// (renderKey) and on "Try again", never with each poll of the run; and again
// now and then while one of them is still rendering, keeping the list shown
// meanwhile.
export function useRenderedVideos(runId: string, renderKey: string) {
  const [attempt, setAttempt] = useState(0);
  const [refresh, setRefresh] = useState(0);
  // Timed refreshes so far: only they lengthen the pause (a return to the tab
  // reads again without it).
  const [timed, setTimed] = useState(0);
  const base = `${runId}:${renderKey}:${attempt}`;
  const key = `${base}:${refresh}`;
  const [loaded, setLoaded] = useState<{ base: string; key: string; state: RenderedVideosState } | null>(null);

  useEffect(() => {
    const controller = new AbortController();

    getRenderedVideos(runId, controller.signal)
      .then((response) => {
        if (!controller.signal.aborted) {
          setLoaded({ base, key, state: { status: "ready", videos: response.videos } });
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          return;
        }

        const failed: RenderedVideosState = { status: "error", message: messageFromError(error, "The videos could not be listed.") };

        // A refresh that fails keeps the list that is shown.
        setLoaded((current) =>
          current?.base === base && current.state.status === "ready" ? { ...current, key } : { base, key, state: failed },
        );
      });

    return () => controller.abort();
  }, [base, key, runId]);

  const state: RenderedVideosState = loaded?.base === base ? loaded.state : { status: "loading" };
  const rendering = state.status === "ready" && state.videos.some((video) => video.status === "rendering");
  const loadedKey = loaded?.key ?? null;
  // When the list last arrived, so a quick return to the tab does not read it again.
  const loadedAtRef = useRef<number | null>(null);

  useEffect(() => {
    loadedAtRef.current = loadedKey === null ? null : Date.now();
  }, [loadedKey]);

  useEffect(() => {
    if (!rendering) {
      return;
    }

    const delay = REFRESH_DELAYS_MS[Math.min(timed, REFRESH_DELAYS_MS.length - 1)];
    // A hidden tab waits: coming back reads the list (below).
    const timer = window.setTimeout(() => {
      if (!isPageHidden()) {
        setTimed((current) => current + 1);
        setRefresh((current) => current + 1);
      }
    }, delay);

    return () => window.clearTimeout(timer);
  }, [loadedKey, rendering, timed]);

  useOnPageVisible(() => {
    if (shouldRefreshOnReturn(loadedAtRef.current, Date.now())) {
      setRefresh((current) => current + 1);
    }
  }, rendering);

  const retry = useCallback(() => setAttempt((current) => current + 1), []);

  return { state, retry };
}
