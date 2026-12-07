"use client";

import { Film, LoaderCircle, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { InlineNotice } from "@/components/ui/inline-notice";
import { rerunQaRun } from "@/features/qa/api";
import { formatDateTime, messageFromError } from "@/features/qa/labels";
import { approvalRows, renderStatus, supportReportText, videoFormatSummary } from "@/features/qa/render-record";
import { approvalEffect, approvalNeedsKyron } from "@/features/template-review/approval-state";
import type { QaRunDetailResponse } from "@/types/api";

// The render side of a generated Kyron course on the QA record: the CPE or
// Stevens video format, the person's approval and its renders, and how the
// render went. Nothing here starts a render.
// The run's live status (clocks, where the work is, the next render check)
// is in the summary above this panel on the QA record page.
export function QaRenderPanel({
  detail,
  onChanged,
}: {
  detail: QaRunDetailResponse;
  onChanged: (detail: QaRunDetailResponse) => void;
}) {
  const run = detail.run;
  const rows = approvalRows(run);
  const status = renderStatus(run);
  // When the Kyron connection, not a site switch, keeps rendering off, say so.
  const connectionCause = approvalNeedsKyron(detail)
    ? "kyron_not_connected"
    : detail.videoBlockedBy === "kyron_access"
      ? "kyron_access"
      : null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Film aria-hidden="true" className="size-4" />
          Video format and rendering
        </CardTitle>
        <CardDescription>
          {detail.videoRenderingOn
            ? "Video rendering is on for this site: approving the course renders the videos in Kyron and uses Kyron credits."
            : connectionCause
              ? approvalEffect(false, connectionCause)
              : "Video rendering is off for this site, so approving the course records the approval and renders nothing."}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5 text-sm">
        <section className="grid gap-2">
          <h3 className="text-sm font-semibold">Video format</h3>
          <VideoFormat detail={detail} onChanged={onChanged} />
        </section>
        <section className="grid gap-2">
          <h3 className="text-sm font-semibold">Approval</h3>
          {rows.length === 0 ? (
            <p className="text-muted-foreground">QA has not asked for an approval yet. It asks once its checks and fixes are done.</p>
          ) : (
            <dl className="grid gap-1.5 sm:grid-cols-[8rem_1fr]">
              {rows.map((row) => (
                <div className="contents" key={row.label}>
                  <dt className="text-muted-foreground">{row.label}</dt>
                  <dd>{row.value}</dd>
                </div>
              ))}
            </dl>
          )}
        </section>
        <section className="grid gap-2">
          <h3 className="text-sm font-semibold">Render</h3>
          <InlineNotice tone={status.tone}>
            <span className="grid gap-2">
              <span>{status.label}</span>
              {status.message ? <span>{status.message}</span> : null}
              {status.supportReport ? (
                <span>
                  <CopySupportReport detail={detail} />
                </span>
              ) : null}
            </span>
          </InlineNotice>
        </section>
      </CardContent>
    </Card>
  );
}

function VideoFormat({
  detail,
  onChanged,
}: {
  detail: QaRunDetailResponse;
  onChanged: (detail: QaRunDetailResponse) => void;
}) {
  const router = useRouter();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const summary = videoFormatSummary(detail.run);

  async function rerun() {
    setWorking(true);
    setError(null);

    try {
      const next = await rerunQaRun(detail.run.id);

      // The same check started working again (for example approved in another
      // tab): show it here instead of opening a new run.
      if (next.run.id === detail.run.id) {
        onChanged(next);
        setWorking(false);

        return;
      }

      router.push(`/qa/runs/${next.run.id}`);
    } catch (rerunError) {
      setError(messageFromError(rerunError, "QA could not be started again."));
      setWorking(false);
    }
  }

  if (!summary) {
    return <p className="text-muted-foreground">This check did not apply a CPE or Stevens video format.</p>;
  }

  return (
    <InlineNotice tone={summary.tone}>
      <span className="grid gap-2">
        <span>
          {summary.text}{" "}
          <span className="text-xs opacity-80">({formatDateTime(detail.run.videoFormat?.at ?? null)})</span>
        </span>
        {summary.canRetry ? (
          <span className="grid gap-1">
            <span>
              {detail.videoRenderingOn ? "Approving now renders the videos without it. " : ""}Running QA again tries
              to apply it before the course is approved.
            </span>
            <span>
              <Button
                disabled={working || detail.pendingStepCount > 0}
                onClick={() => void rerun()}
                size="sm"
                type="button"
                variant="outline"
              >
                {working ? <LoaderCircle aria-hidden="true" className="animate-spin" /> : <RefreshCw aria-hidden="true" />}
                Run QA again to apply it
              </Button>
            </span>
            {error ? <span role="alert">{error}</span> : null}
          </span>
        ) : null}
      </span>
    </InlineNotice>
  );
}

// Copies a report for Kyron support from what the app recorded about a failed
// render. No signed links are included.
export function CopySupportReport({ detail }: { detail: QaRunDetailResponse }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(supportReportText(detail));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <Button onClick={() => void copy()} size="sm" type="button" variant="ghost">
      {copied ? "Copied" : "Copy report for Kyron support"}
    </Button>
  );
}
