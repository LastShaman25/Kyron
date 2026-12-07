"use client";

import { LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { InlineNotice } from "@/components/ui/inline-notice";
import { PageHeader } from "@/components/ui/page-header";
import { getQaMetrics, listQaRuns } from "@/features/qa/api";
import { QaMetricsCards } from "@/features/qa/components/qa-metrics-cards";
import { QaRunList } from "@/features/qa/components/qa-run-list";
import { ACTIVE_STAGES, messageFromError } from "@/features/qa/labels";
import { isPageHidden, shouldRefreshOnReturn } from "@/features/shared/live/page-visible";
import { useOnPageVisible } from "@/features/shared/live/use-live";
import type { QaMetricsResponse, QaRunSummary } from "@/types/api";

const REFRESH_MS = 20_000;

type DashboardState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; runs: QaRunSummary[]; metrics: QaMetricsResponse };

export function QaDashboard() {
  const [state, setState] = useState<DashboardState>({ status: "loading" });
  // A failed refresh keeps the last list on screen and says so here.
  const [refreshError, setRefreshError] = useState("");
  const loadNow = useRef<(() => void) | null>(null);
  const lastLoadAt = useRef<number | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let loading = false;
    // Whether the last list had a running check; only then does it refresh.
    let active = false;
    let timer: number | undefined;

    // A hidden tab skips the load but keeps the timer; the return to the tab
    // loads at once.
    function schedule() {
      timer = window.setTimeout(() => {
        if (isPageHidden()) {
          schedule();
        } else {
          void load();
        }
      }, REFRESH_MS);
    }

    // The next load starts 20 s after this one ends, so slow answers never
    // pile up. A load while one is running is dropped.
    async function load() {
      if (loading || signal.aborted) {
        return;
      }

      loading = true;
      window.clearTimeout(timer);

      try {
        const [{ runs }, metrics] = await Promise.all([listQaRuns(signal), getQaMetrics(signal)]);

        if (!signal.aborted) {
          active = runs.some((run) => ACTIVE_STAGES.has(run.stage));
          setState({ status: "ready", runs, metrics });
          setRefreshError("");
        }
      } catch (error) {
        if (!signal.aborted) {
          const message = messageFromError(error, "QA data could not be loaded.");

          setState((current) => (current.status === "ready" ? current : { status: "error", message }));
          setRefreshError(message);
        }
      } finally {
        loading = false;
        lastLoadAt.current = Date.now();

        if (!signal.aborted && active) {
          schedule();
        }
      }
    }

    loadNow.current = () => void load();
    void load();

    return () => {
      controller.abort();
      window.clearTimeout(timer);
      loadNow.current = null;
    };
  }, []);

  // Coming back always catches up, so a check started elsewhere shows at once.
  useOnPageVisible(() => {
    if (shouldRefreshOnReturn(lastLoadAt.current, Date.now())) {
      loadNow.current?.();
    }
  });

  return (
    <div className="grid gap-6">
      <PageHeader
        description="Quality checks run inside course generation: each course setup is checked and fixed before Kyron builds it, and each generated lesson is checked once Kyron finishes. This page shows them across workspaces."
        title="QA agent"
      />

      {state.status === "loading" ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
          Loading quality checks…
        </p>
      ) : null}
      {state.status === "error" ? <InlineNotice tone="error">{state.message}</InlineNotice> : null}
      {state.status === "ready" && refreshError ? (
        <InlineNotice tone="warning">
          Showing the last loaded checks. The refresh failed: {refreshError}
        </InlineNotice>
      ) : null}
      {state.status === "ready" ? (
        <>
          <QaMetricsCards metrics={state.metrics} />
          <QaRunList runs={state.runs} />
        </>
      ) : null}
    </div>
  );
}
