"use client";

import { CheckCircle2, Film, LoaderCircle, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { InlineNotice } from "@/components/ui/inline-notice";
import { approveQaRender } from "@/features/qa/api";
import { QaLiveStatus } from "@/features/qa/components/qa-live-status";
import { formatDateTime, messageFromError } from "@/features/qa/labels";
import {
  approvalEffect,
  approvalView,
  canRenderNow,
  renderingOffNotice,
  writeBlockedNotice,
} from "@/features/template-review/approval-state";
import type { QaRunDetailResponse } from "@/types/api";

// Step 4 → 5: the person who checked the course's content and scenes approves
// it. With video rendering on, approving renders the videos. QA's findings and
// fixes are on the QA record, not here.
export function ApprovalCard({
  detail,
  nextCheckAt = null,
  onChanged,
  onRerun,
}: {
  detail: QaRunDetailResponse;
  // When the next render check may run, from the page's QA loop.
  nextCheckAt?: number | null;
  onChanged: (detail: QaRunDetailResponse | null) => void;
  onRerun: (runId: string) => Promise<void>;
}) {
  const run = detail.run;
  const view = approvalView(detail);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Film aria-hidden="true" className="size-4" />
          {detail.videoRenderingOn ? "Approve and render" : "Approve the course"}
        </CardTitle>
        <CardDescription>{approvalEffect(detail.videoRenderingOn)}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm">
        {!detail.contentWritable && view !== "approved" ? (
          <p className="text-warning-foreground">{writeBlockedNotice(detail.writeBlockedBy)}</p>
        ) : null}
        {view === "working" ? (
          <div className="grid gap-2" role="status">
            <p>QA is checking and fixing the course. It appears here for your approval when QA finishes.</p>
            <QaLiveStatus active className="text-muted-foreground" nextCheckAt={nextCheckAt} run={run} />
          </div>
        ) : view === "pending" ? (
          <ApproveControl onChanged={onChanged} runId={run.id} videoRenderingOn={detail.videoRenderingOn} />
        ) : view === "approved" ? (
          <ApprovedState detail={detail} nextCheckAt={nextCheckAt} onChanged={onChanged} onRerun={onRerun} />
        ) : (
          <p className="text-muted-foreground">{run.stageMessage}</p>
        )}
      </CardContent>
    </Card>
  );
}

function ApproveControl({
  onChanged,
  runId,
  videoRenderingOn,
}: {
  onChanged: (detail: QaRunDetailResponse | null) => void;
  runId: string;
  videoRenderingOn: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function approve() {
    setWorking(true);
    setError(null);

    try {
      onChanged(await approveQaRender(runId));
    } catch (approvalError) {
      setError(messageFromError(approvalError, "The approval could not be saved."));
      // The lesson may have changed in Kyron; reload to show the new check.
      onChanged(null);
    } finally {
      setWorking(false);
      setConfirming(false);
    }
  }

  return (
    <div className="grid gap-3">
      <p>QA finished checking and fixing the course. Check its content and scenes below, then approve it.</p>
      {error ? <InlineNotice tone="error">{error}</InlineNotice> : null}
      {confirming ? (
        <div className="grid gap-2 rounded-lg border border-warning/40 bg-warning/5 p-3">
          <p>
            {videoRenderingOn
              ? "Approving renders the videos in Kyron and uses Kyron credits. It covers up to two renders: the first, and one re-render if QA has to fix the narration afterwards."
              : approvalEffect(false)}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button disabled={working} onClick={() => void approve()} type="button">
              {working ? <LoaderCircle aria-hidden="true" className="animate-spin" /> : <CheckCircle2 aria-hidden="true" />}
              Confirm approval
            </Button>
            <Button disabled={working} onClick={() => setConfirming(false)} type="button" variant="outline">
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <Button className="w-fit" onClick={() => setConfirming(true)} type="button">
          <CheckCircle2 aria-hidden="true" />
          {videoRenderingOn ? "Approve and render video" : "Approve the course"}
        </Button>
      )}
    </div>
  );
}

function ApprovedState({
  detail,
  nextCheckAt,
  onChanged,
  onRerun,
}: {
  detail: QaRunDetailResponse;
  nextCheckAt: number | null;
  onChanged: (detail: QaRunDetailResponse | null) => void;
  onRerun: (runId: string) => Promise<void>;
}) {
  const run = detail.run;
  const approval = run.renderApproval;
  const stopped = run.stage === "blocked" || run.stage === "error";

  return (
    <div className="grid gap-2">
      <p className="flex items-center gap-2">
        <CheckCircle2 aria-hidden="true" className="size-4 text-success" />
        Approved by {approval?.decidedBy ?? "a person"} on {formatDateTime(approval?.decidedAt ?? null)}.
      </p>
      {approval?.renderingOff && !run.media ? (
        canRenderNow(detail) ? (
          <>
            <InlineNotice>
              You approved the course while video rendering was off on this site, so nothing was rendered. Rendering
              is on now; the videos render only when you ask.
            </InlineNotice>
            <RenderNow onChanged={onChanged} runId={run.id} />
          </>
        ) : (
          <InlineNotice>{renderingOffNotice(detail.videoBlockedBy)}</InlineNotice>
        )
      ) : run.media?.status === "checked" ? (
        <p className="text-muted-foreground">The video was rendered and its narration checked. {run.stageMessage}</p>
      ) : run.media?.status === "failed" || stopped ? (
        <RenderFailed detail={detail} onRerun={onRerun} />
      ) : detail.pendingStepCount > 0 ? (
        <div className="text-muted-foreground" role="status">
          <QaLiveStatus active nextCheckAt={nextCheckAt} run={run} />
        </div>
      ) : (
        <p className="text-muted-foreground">{run.stageMessage}</p>
      )}
    </div>
  );
}

// The render or its check failed: say why, point to the QA record for the
// details (and the report for Kyron support), and offer a fresh QA check,
// which waits for a new approval before anything is rendered again.
function RenderFailed({ detail, onRerun }: { detail: QaRunDetailResponse; onRerun: (runId: string) => Promise<void> }) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = detail.run;

  async function rerun() {
    setWorking(true);
    setError(null);

    try {
      await onRerun(run.id);
    } catch (rerunError) {
      setError(messageFromError(rerunError, "QA could not be started again."));
    } finally {
      setWorking(false);
    }
  }

  return (
    <InlineNotice tone="error">
      <span className="grid gap-2">
        <span>{run.media?.message ?? run.stageMessage}</span>
        <span>
          The{" "}
          <Link className="font-medium underline underline-offset-4" href={`/qa/runs/${run.id}`}>
            QA record
          </Link>{" "}
          has the details{run.media?.status === "failed" ? " and a report to copy for Kyron support" : ""}.
        </span>
        <span>
          Running QA again checks the course again (a few model calls; QA may fix content in Kyron) and waits for a
          new approval before rendering. Each render re-renders every video in the lesson.
        </span>
        {error ? <span>{error}</span> : null}
        <span>
          <Button disabled={working} onClick={() => void rerun()} size="sm" type="button" variant="outline">
            {working ? <LoaderCircle aria-hidden="true" className="animate-spin" /> : <RefreshCw aria-hidden="true" />}
            Run QA again
          </Button>
        </span>
      </span>
    </InlineNotice>
  );
}

// One click renders a course that was approved while rendering was off.
function RenderNow({ onChanged, runId }: { onChanged: (detail: QaRunDetailResponse | null) => void; runId: string }) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function render() {
    setWorking(true);
    setError(null);

    try {
      onChanged(await approveQaRender(runId));
    } catch (approvalError) {
      setError(messageFromError(approvalError, "The render could not be started."));
    } finally {
      setWorking(false);
    }
  }

  return (
    <div className="grid gap-2">
      {error ? <InlineNotice tone="error">{error}</InlineNotice> : null}
      <Button className="w-fit" disabled={working} onClick={() => void render()} type="button" variant="outline">
        {working ? <LoaderCircle aria-hidden="true" className="animate-spin" /> : <Film aria-hidden="true" />}
        Render now (uses Kyron credits)
      </Button>
    </div>
  );
}
