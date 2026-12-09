"use client";

import { Download, LoaderCircle, RefreshCw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { ElapsedTime } from "@/components/ui/elapsed-time";
import { InlineNotice } from "@/components/ui/inline-notice";
import {
  downloadVideosZip,
  formatDownloadSize,
  saveZip,
  savedMessage,
  stoppedMessage,
  type VideoDownloadProgress,
  type VideoZip,
  type VideoZipPlan,
  zipContentsNote,
} from "@/features/template-review/video-download";

type DownloadState =
  | { status: "idle" }
  | { status: "running"; startedAt: number; progress: VideoDownloadProgress | null }
  // `plan`: the videos this ZIP has (the page's list may have more by now).
  | { status: "done"; zip: VideoZip; plan: VideoZipPlan }
  | { status: "stopped"; message: string }
  | { status: "cancelled" };

const LEAVE_QUESTION = "The video download is not finished. Leave this page and cancel it? Nothing is saved.";

// "Download all videos": the rendered videos and their captions as one ZIP,
// built in the browser and saved when every video is in. While it runs, the
// page shows which video it is on, how much came, a ticking clock and a
// Cancel button, and it asks before the page is left (closed, reloaded, or a
// link to another page of the app). The parent keys this by render, so a new
// render starts over; unmounting (QA hiding the videos for a re-render)
// cancels a running download.
export function DownloadVideos({
  checkingNarration,
  plan,
  render,
  runId,
}: {
  checkingNarration: boolean;
  plan: VideoZipPlan;
  render: number;
  runId: string;
}) {
  const [state, setState] = useState<DownloadState>({ status: "idle" });
  const controllerRef = useRef<AbortController | null>(null);
  const progressRef = useRef<VideoDownloadProgress | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const startRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const wasRunning = useRef(false);
  const running = state.status === "running";

  useEffect(() => () => controllerRef.current?.abort(), []);

  // The button that was pressed goes away when the panel changes: keep the
  // keyboard focus on the panel's own button, unless it moved elsewhere.
  useEffect(() => {
    const active = document.activeElement;
    const focusLost = !active || active === document.body || Boolean(boxRef.current?.contains(active));

    if (focusLost && (running || wasRunning.current)) {
      (running ? cancelRef : startRef).current?.focus();
    }

    wasRunning.current = running;
  }, [running]);

  // Leaving the page drops a download that is not saved yet: ask first, for
  // a closed or reloaded tab and for the app's own links (which change the
  // page without unloading it).
  useEffect(() => {
    if (!running) {
      return;
    }

    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    const guardLinks = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }

      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;

      if (!(link instanceof HTMLAnchorElement) || link.hasAttribute("download") || (link.target && link.target !== "_self")) {
        return;
      }

      const to = new URL(link.href, window.location.href);
      const here = window.location;

      // Another site unloads the page (beforeunload asks); a link within
      // this page (#…) leaves nothing.
      if (to.origin !== here.origin || (to.pathname === here.pathname && to.search === here.search)) {
        return;
      }

      if (!window.confirm(LEAVE_QUESTION)) {
        event.preventDefault();
      }
    };

    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", guardLinks, true);

    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", guardLinks, true);
    };
  }, [running]);

  async function start() {
    controllerRef.current?.abort();

    const controller = new AbortController();
    const downloading = plan;

    controllerRef.current = controller;
    progressRef.current = null;
    setState({ status: "running", startedAt: Date.now(), progress: null });

    try {
      const zip = await downloadVideosZip({
        runId,
        render,
        plan: downloading,
        signal: controller.signal,
        onProgress: (progress) => {
          progressRef.current = progress;
          setState((current) => (current.status === "running" ? { ...current, progress } : current));
        },
      });

      if (controller.signal.aborted) {
        return;
      }

      saveZip(zip.blob, downloading.fileName);
      setState({ status: "done", zip, plan: downloading });
    } catch (error) {
      // Cancel (or leaving the page) already set what shows.
      if (controller.signal.aborted) {
        return;
      }

      setState({ status: "stopped", message: stoppedMessage(downloading, progressRef.current, error) });
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    }
  }

  function cancel() {
    controllerRef.current?.abort();
    controllerRef.current = null;
    setState({ status: "cancelled" });
  }

  if (state.status === "running") {
    const progress = state.progress;
    const percent = Math.round((progress?.fraction ?? 0) * 100);

    return (
      <div className="grid gap-2 rounded-lg border border-border/80 p-3" ref={boxRef}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <LoaderCircle aria-hidden="true" className="size-4 animate-spin text-muted-foreground" />
          <span role="status">
            {progress ? `Downloading video ${progress.video} of ${progress.videoCount}` : "Starting the download…"}
          </span>
          {progress && progress.bytes > 0 ? (
            <span className="tabular-nums text-muted-foreground">{formatDownloadSize(progress.bytes)}</span>
          ) : null}
          <ElapsedTime className="text-xs text-muted-foreground" since={state.startedAt} />
          <Button className="ml-auto" onClick={cancel} ref={cancelRef} size="xs" type="button" variant="outline">
            <X aria-hidden="true" />
            Cancel
          </Button>
        </div>
        <div
          aria-label="Download progress"
          aria-valuemax={100}
          aria-valuemin={0}
          aria-valuenow={percent}
          className="h-1.5 overflow-hidden rounded-full bg-muted"
          role="progressbar"
        >
          <div className="h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
        </div>
        <p className="text-xs text-muted-foreground">
          Keep this page open: the ZIP is saved once every video is in, and leaving the page cancels it.
          {checkingNarration ? " If QA renders the videos again meanwhile, the download stops and nothing is saved." : ""}
        </p>
      </div>
    );
  }

  return (
    <div className="grid gap-2" ref={boxRef}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button onClick={() => void start()} ref={startRef} size="sm" type="button" variant="outline">
          <Download aria-hidden="true" />
          Download all videos
        </Button>
        <span className="text-xs text-muted-foreground">{zipContentsNote(plan)}</span>
      </div>
      {state.status === "done" ? (
        <InlineNotice
          actions={
            <Button onClick={() => saveZip(state.zip.blob, state.plan.fileName)} size="sm" type="button" variant="outline">
              <Download aria-hidden="true" />
              Save again
            </Button>
          }
          tone={state.zip.withoutCaptions.length > 0 ? "warning" : "success"}
        >
          {savedMessage(state.plan, state.zip, plan)} If your browser did not save it, use Save again.
        </InlineNotice>
      ) : state.status === "stopped" ? (
        <InlineNotice
          actions={
            <Button onClick={() => void start()} size="sm" type="button" variant="outline">
              <RefreshCw aria-hidden="true" />
              Try again
            </Button>
          }
          tone="error"
        >
          {state.message}
        </InlineNotice>
      ) : state.status === "cancelled" ? (
        <p className="text-xs text-muted-foreground" role="status">
          Download cancelled. Nothing was saved.
        </p>
      ) : null}
    </div>
  );
}
