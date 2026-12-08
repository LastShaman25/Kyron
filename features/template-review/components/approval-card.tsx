"use client";

import { CheckCircle2, Film, LoaderCircle } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { InlineNotice } from "@/components/ui/inline-notice";
import { approveQaRender } from "@/features/qa/api";
import { QaLiveStatus } from "@/features/qa/components/qa-live-status";
import { finalStageMessage, formatDateTime, messageFromError } from "@/features/qa/labels";
import {
  approvalEffect,
  approvalHeader,
  approvalNeedsKyron,
  approvalView,
  canRenderNow,
  renderingOffNotice,
  stoppedForKyronSignIn,
  writeNoticeFor,
} from "@/features/template-review/approval-state";
import { RerunButton } from "@/features/template-review/components/rerun-button";
import { reRendering, renderView } from "@/features/template-review/render-view";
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
  // Its own message and follow-up say it all.
  const signInStop = stoppedForKyronSignIn(detail);
  const needsKyron = approvalNeedsKyron(detail);
  // What approving does when it renders nothing, and why, for the confirm box.
  const effect = approvalEffect(detail.videoRenderingOn, needsKyron ? "kyron_not_connected" : detail.videoBlockedBy);
  const header = approvalHeader(detail);
  const writeNotice = writeNoticeFor(detail);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Film aria-hidden="true" className="size-4" />
          {detail.videoRenderingOn ? "Approve and render" : "Approve the course"}
        </CardTitle>
        {header ? <CardDescription>{header}</CardDescription> : null}
      </CardHeader>
      <CardContent className="grid gap-3 text-sm">
        {writeNotice ? <p className="text-warning-foreground">{writeNotice}</p> : null}
        {view === "working" ? (
          <div className="grid gap-2" role="status">
            <p>QA is checking and fixing the course. It appears here for your approval when QA finishes.</p>
            <QaLiveStatus active className="text-muted-foreground" nextCheckAt={nextCheckAt} run={run} />
          </div>
        ) : view === "pending" ? (
          <ApproveControl
            effect={effect}
            needsKyron={needsKyron}
            onChanged={onChanged}
            runId={run.id}
            videoRenderingOn={detail.videoRenderingOn}
          />
        ) : view === "approved" ? (
          <ApprovedState detail={detail} nextCheckAt={nextCheckAt} onChanged={onChanged} onRerun={onRerun} />
        ) : signInStop ? (
          <div className="grid justify-items-start gap-2">
            <p className="text-warning-foreground">{finalStageMessage(detail)}</p>
            <RerunButton onRerun={onRerun} runId={run.id} />
          </div>
        ) : (
          <p className="text-muted-foreground">{run.stageMessage}</p>
        )}
      </CardContent>
    </Card>
  );
}

// effect: what approving does when it renders nothing, and why; needsKyron:
// approving cannot work until the admin connects Kyron (the card says so).
function ApproveControl({
  effect,
  needsKyron,
  onChanged,
  runId,
  videoRenderingOn,
}: {
  effect: string;
  needsKyron: boolean;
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
              : effect}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button disabled={working || needsKyron} onClick={() => void approve()} type="button">
              {working ? <LoaderCircle aria-hidden="true" className="animate-spin" /> : <CheckCircle2 aria-hidden="true" />}
              Confirm approval
            </Button>
            <Button disabled={working} onClick={() => setConfirming(false)} type="button" variant="outline">
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <Button className="w-fit" disabled={needsKyron} onClick={() => setConfirming(true)} type="button">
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
  const videosShown = renderView(detail).kind === "videos";

  // A stop comes before a checked narration: a re-render that stopped (or
  // was never sent) leaves the first render's check in place.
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
      ) : run.media?.status === "failed" || stopped ? (
        <RenderFailed detail={detail} onRerun={onRerun} />
      ) : detail.pendingStepCount > 0 && reRendering(detail) ? (
        // Before the "checked" branch: the first render's check stays until
        // the re-render request is sent.
        <div className="grid gap-1 text-muted-foreground" role="status">
          <p>
            QA fixed the narration, so Kyron is rendering the videos again. The earlier videos are hidden until it
            finishes, since they still have the old narration.
          </p>
          <QaLiveStatus active nextCheckAt={nextCheckAt} run={run} />
        </div>
      ) : run.media?.status === "checked" ? (
        <div className="grid gap-1 text-muted-foreground" role={detail.pendingStepCount > 0 ? "status" : undefined}>
          <p>
            {videosShown
              ? "The videos are rendered. QA checked their narration against the script you approved."
              : "The video was rendered and its narration checked."}{" "}
            {detail.pendingStepCount > 0 ? "" : run.stageMessage}
          </p>
          {/* QA may still fix the narration and render once more. */}
          {detail.pendingStepCount > 0 ? <QaLiveStatus active nextCheckAt={nextCheckAt} run={run} /> : null}
        </div>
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
  const run = detail.run;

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
        <RerunButton onRerun={onRerun} runId={run.id} />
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
