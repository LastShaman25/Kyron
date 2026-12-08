"use client";

import { ArrowLeft, LoaderCircle, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { Button, buttonVariants } from "@/components/ui/button";
import { ElapsedTime } from "@/components/ui/elapsed-time";
import { InlineNotice } from "@/components/ui/inline-notice";
import { PageHeader } from "@/components/ui/page-header";
import { WorkLocation } from "@/components/ui/work-location";
import { useDraftPolling } from "@/features/drafts/kyron-drafts/hooks/use-draft-polling";
import type { DraftPollingState } from "@/features/drafts/kyron-drafts/types";
import { getDraftWorkspace } from "@/features/drafts/workspaces/api";
import { rerunQaRun } from "@/features/qa/api";
import { useWorkspaceQa } from "@/features/qa/hooks/use-workspace-qa";
import { messageFromError } from "@/features/qa/labels";
import { shouldRefreshOnReturn } from "@/features/shared/live/page-visible";
import { useOnPageVisible } from "@/features/shared/live/use-live";
import {
  awaitsKyronRestart,
  changedAfterApproval,
  showsCourse,
  stoppedForKyronSignIn,
} from "@/features/template-review/approval-state";
import { ApprovalCard } from "@/features/template-review/components/approval-card";
import { CourseReview } from "@/features/template-review/components/course-review";
import { CourseStepBar } from "@/features/template-review/components/course-step-bar";
import { RenderedVideos } from "@/features/template-review/components/rendered-videos";
import { RerunButton } from "@/features/template-review/components/rerun-button";
import { TemplateContent } from "@/features/template-review/components/template-content";
import { type CourseReviewState, useCourseReview } from "@/features/template-review/hooks/use-course-review";
import { renderView, reviewPageTitle } from "@/features/template-review/render-view";
import { anchorFromHash, reportTopics } from "@/features/template-review/report";
import { courseSteps } from "@/features/template-review/steps";
import { LENGTH_LEVEL_LABELS, levelForDuration, levelTargetsSummary } from "@/lib/length-targets";
import { draftWorkLocation } from "@/lib/work-location";
import type { DraftWorkspace, KyronCourseReview, QaRunDetailResponse } from "@/types/api";

const WAIT_FOR_RUN_MS = 15_000;
// How often an open page looks for the check QA starts again by itself.
const WAIT_FOR_RESTART_MS = 20_000;

// Steps 3–5 for the workspace owner: Kyron builds the course and QA checks
// and fixes its content and scene setup, the owner checks the course content
// (step 4, "Check content & scenes") and approves it, then the videos render.
// QA's results and references are on the QA record, which this page links to.
export function TemplateReviewPage({ workspaceId }: { workspaceId: string }) {
  const [workspace, setWorkspace] = useState<DraftWorkspace | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [qaRefreshKey, setQaRefreshKey] = useState(0);
  const polling = useDraftPolling(workspace?.kyronDraftId ?? null);
  const {
    applyQa,
    nextCheckAt,
    state: qaState,
  } = useWorkspaceQa(workspaceId, { onSetupSettled: () => undefined, refreshKey: qaRefreshKey });
  const qa = qaState.status === "ready" ? qaState.qa : null;
  const lesson = qa?.lesson ?? null;
  const generated = polling.state.phase === "complete";
  // When this page last looked for the lesson check, so a quick return to the
  // tab does not look again.
  const lastLookAtRef = useRef<number | null>(null);

  useEffect(() => {
    const controller = new AbortController();

    getDraftWorkspace(workspaceId, controller.signal)
      .then((loaded) => {
        if (!controller.signal.aborted) {
          setWorkspace(loaded);
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setLoadError(messageFromError(error, "The workspace could not be loaded."));
        }
      });

    return () => controller.abort();
  }, [workspaceId]);

  const { checkNow } = polling;

  // Kyron finished, but QA has not started the lesson check yet: look again,
  // and re-sync the draft, which starts the check if it was missed.
  useEffect(() => {
    if (!generated || lesson) {
      return;
    }

    // Each wait starts right after a look (or when Kyron finished).
    lastLookAtRef.current = Date.now();

    const timer = window.setTimeout(() => {
      checkNow();
      setQaRefreshKey((key) => key + 1);
    }, WAIT_FOR_RUN_MS);

    return () => window.clearTimeout(timer);
  }, [checkNow, generated, lesson, qaRefreshKey]);

  // Kyron was connected after this check stopped for the Kyron sign-in, so QA
  // starts it again by itself (or already has): look for the new check now
  // and then, so the page does not keep offering Run QA again on the old one.
  const restartDue = lesson !== null && awaitsKyronRestart(lesson);

  useEffect(() => {
    if (!restartDue) {
      return;
    }

    const timer = window.setTimeout(() => setQaRefreshKey((key) => key + 1), WAIT_FOR_RESTART_MS);

    return () => window.clearTimeout(timer);
  }, [restartDue, qaRefreshKey]);

  // Coming back to the tab looks at once instead of waiting out the timer.
  useOnPageVisible(() => {
    const now = Date.now();

    if (!shouldRefreshOnReturn(lastLookAtRef.current, now)) {
      return;
    }

    lastLookAtRef.current = now;
    // The draft poll re-syncs the draft on its own when the tab comes back
    // (and queues QA if Kyron finished), so a second sync here would only
    // race it; reloading the QA state is enough.
    setQaRefreshKey((key) => key + 1);
  }, generated && !lesson);

  function handleApprovalChange(detail: QaRunDetailResponse | null) {
    if (detail && qa) {
      applyQa({ ...qa, lesson: detail });
    } else {
      setQaRefreshKey((key) => key + 1);
    }
  }

  async function handleRerun(runId: string) {
    const detail = await rerunQaRun(runId);

    handleApprovalChange(detail);
  }

  if (loadError) {
    return <InlineNotice tone="error">{loadError}</InlineNotice>;
  }

  if (!workspace) {
    return <Loading label="Loading the course…" />;
  }

  const level = levelForDuration(workspace.duration);

  return (
    <div className="grid gap-6">
      <PageHeader
        description={
          level
            ? `Length: ${LENGTH_LEVEL_LABELS[level]} · ${levelTargetsSummary(level)}`
            : "Check the content and scenes Kyron built, after QA's fixes, then approve the course."
        }
        eyebrow={
          <Link
            className={buttonVariants({ className: "-ml-3 w-fit text-muted-foreground", size: "sm", variant: "ghost" })}
            href={`/drafts/${workspace.id}`}
          >
            <ArrowLeft aria-hidden="true" />
            Back to the plan
          </Link>
        }
        title={reviewPageTitle(workspace.name, lesson ? renderView(lesson) : { kind: "course" })}
      />
      <CourseStepBar
        steps={courseSteps({ draftStatus: polling.state.draft?.status ?? null, lessonRun: lesson?.run ?? null, workspace })}
      />
      {qaState.status === "error" ? <InlineNotice tone="error">{qaState.message}</InlineNotice> : null}
      {qaState.status === "ready" && qaState.advanceError ? <InlineNotice tone="error">{qaState.advanceError}</InlineNotice> : null}
      <ReviewBody
        hasDraft={workspace.kyronDraftId !== null}
        lesson={lesson}
        nextCheckAt={nextCheckAt.lesson}
        onApprovalChange={handleApprovalChange}
        onCheckDraft={polling.checkNow}
        onRerun={handleRerun}
        polling={polling.state}
        workspaceId={workspace.id}
      />
    </div>
  );
}

function ReviewBody({
  hasDraft,
  lesson,
  nextCheckAt,
  onApprovalChange,
  onCheckDraft,
  onRerun,
  polling,
  workspaceId,
}: {
  hasDraft: boolean;
  lesson: QaRunDetailResponse | null;
  nextCheckAt: number | null;
  onApprovalChange: (detail: QaRunDetailResponse | null) => void;
  onCheckDraft: () => void;
  onRerun: (runId: string) => Promise<void>;
  polling: DraftPollingState;
  workspaceId: string;
}) {
  const generated = polling.phase === "complete";

  if (!hasDraft) {
    return (
      <InlineNotice>
        The plan has not been sent to Kyron yet.{" "}
        <Link className="font-medium underline underline-offset-4" href={`/drafts/${workspaceId}`}>
          Finish the plan
        </Link>{" "}
        and create the Kyron draft first.
      </InlineNotice>
    );
  }

  if (!lesson && (polling.phase === "generation_error" || polling.phase === "unavailable" || polling.phase === "request_error")) {
    return (
      <InlineNotice tone="error">
        {polling.phase === "generation_error"
          ? `Kyron could not build the course.${polling.draft?.statusMessage ? ` ${polling.draft.statusMessage}` : ""}`
          : (polling.errorMessage ?? "The Kyron draft could not be reached.")}{" "}
        <button className="font-medium underline underline-offset-4" onClick={onCheckDraft} type="button">
          Check again
        </button>
      </InlineNotice>
    );
  }

  if (!generated && !lesson) {
    return (
      <Loading label="Kyron is building the course. This page updates on its own.">
        <WorkLocation location={draftWorkLocation("building")} />
        {polling.draft ? (
          <p>
            Building for <ElapsedTime since={polling.draft.createdAt} />
          </p>
        ) : null}
      </Loading>
    );
  }

  if (!lesson) {
    return (
      <Loading label="Kyron finished. Waiting for QA to start checking the course…">
        <WorkLocation location={draftWorkLocation("starting_qa")} />
      </Loading>
    );
  }

  const stopped = lesson.run.stage === "blocked" || lesson.run.stage === "error" || !lesson.snapshot;

  // While QA works, the approval card says so; the course appears once QA
  // asks for the approval, as the copy QA asked about. A finished check with
  // no approval step (pasted content) keeps showing the scenes QA checked. A
  // check stopped for the Kyron sign-in is told, with Run QA again, in the
  // approval card alone.
  return (
    <>
      <ApprovalCard detail={lesson} nextCheckAt={nextCheckAt} onChanged={onApprovalChange} onRerun={onRerun} />
      {showsCourse(lesson) ? (
        <CourseContent detail={lesson} />
      ) : lesson.pendingStepCount > 0 || stoppedForKyronSignIn(lesson) ? null : stopped ? (
        <StoppedRun detail={lesson} onRerun={onRerun} />
      ) : (
        <TemplateContent detail={lesson} topics={reportTopics(lesson)} />
      )}
      <p className="text-xs text-muted-foreground">
        What QA checked, fixed and could not fix, with its references, is on the{" "}
        <Link className="font-medium text-primary underline-offset-4 hover:underline" href={`/qa/runs/${lesson.run.id}`}>
          QA record
        </Link>
        .
      </p>
    </>
  );
}

// The course of the approval's snapshot, fetched on its own. Once Kyron's
// render is over, its videos come first and the approved content is folded
// away below them. A check without a full copy of the course (or one that
// cannot be loaded) shows the scenes QA checked instead.
function CourseContent({ detail }: { detail: QaRunDetailResponse }) {
  const { retry, state } = useCourseReview(detail.run.id, detail.run.renderApproval?.snapshotId ?? null);
  const review = state.status === "ready" ? state.review : null;
  const view = renderView(detail);

  useScrollToHash(state.status !== "loading");

  if (state.status === "loading") {
    return <Loading label="Loading the course…" />;
  }

  const content = <ApprovedContent detail={detail} retry={retry} review={review} state={state} />;

  // The videos are grouped by the approved course's topics, so a check
  // without its copy keeps showing the content.
  if (view.kind !== "videos" || !review) {
    return content;
  }

  return (
    <>
      <RenderedVideos review={review} runId={detail.run.id} view={view} />
      <details className="rounded-lg border border-border/80">
        <summary className="cursor-pointer px-4 py-3 text-sm font-medium">Content you approved</summary>
        <div className="grid gap-4 border-t border-border/80 p-4">{content}</div>
      </details>
    </>
  );
}

function ApprovedContent({
  detail,
  retry,
  review,
  state,
}: {
  detail: QaRunDetailResponse;
  retry: () => void;
  review: KyronCourseReview | null;
  state: CourseReviewState;
}) {
  const changed = changedAfterApproval(detail) || (state.status === "ready" && state.changedAfterApproval);

  return (
    <>
      {changed ? (
        <InlineNotice>
          QA changed the course after your approval, for example a narration fix after the render.{" "}
          {review
            ? "This page shows the course as you approved it; the QA record lists the changes."
            : "The QA record lists the changes."}
        </InlineNotice>
      ) : null}
      {review ? (
        <CourseReview review={review} runId={detail.run.id} videoFormat={detail.run.videoFormat ?? null} />
      ) : (
        <>
          {state.status === "error" ? (
            <InlineNotice
              actions={
                <Button onClick={retry} size="sm" type="button" variant="outline">
                  <RefreshCw aria-hidden="true" />
                  Try again
                </Button>
              }
              tone="warning"
            >
              The full course could not be loaded: {state.message} The scenes QA checked are shown instead.
            </InlineNotice>
          ) : (
            <InlineNotice>
              This check has no full copy of the course, so only the scenes and questions QA checked are shown.
            </InlineNotice>
          )}
          {detail.snapshot ? <TemplateContent detail={detail} topics={reportTopics(detail)} /> : null}
        </>
      )}
    </>
  );
}

// Links from the QA record open an asset (#asset-…). The course loads after
// the page, so the browser cannot scroll there itself: do it once it is shown.
// An asset in the folded-away content (once the videos are shown) is unfolded
// first, also for a link on this page ("Its content and scenes").
function useScrollToHash(ready: boolean) {
  const scrolled = useRef(false);

  useEffect(() => {
    if (!ready) {
      return;
    }

    if (!scrolled.current) {
      scrolled.current = true;
      showHashTarget();
    }

    window.addEventListener("hashchange", showHashTarget);

    return () => window.removeEventListener("hashchange", showHashTarget);
  }, [ready]);
}

function showHashTarget() {
  const id = anchorFromHash(window.location.hash);
  const target = id ? document.getElementById(id) : null;

  if (!target) {
    return;
  }

  const folded = target.closest("details");

  if (folded && !folded.open) {
    folded.open = true;
  }

  target.scrollIntoView({ block: "start" });
}

// The run ended without asking for an approval (for example Kyron was not
// connected, or QA ran out of budget): say so and offer a fresh check. The
// approval card above gives QA's reason.
function StoppedRun({ detail, onRerun }: { detail: QaRunDetailResponse; onRerun: (runId: string) => Promise<void> }) {
  return (
    <InlineNotice tone="error">
      <span className="grid gap-2">
        <span>
          {detail.snapshot
            ? "QA stopped before it asked for your approval, so there is nothing to approve yet."
            : "QA could not read the course from Kyron."}{" "}
          Running QA again checks the course again and asks for your approval when it is done.
        </span>
        <RerunButton onRerun={onRerun} runId={detail.run.id} />
      </span>
    </InlineNotice>
  );
}

// A spinner and what is happening; any details (where it runs, a clock) go
// below, outside the status so they are not read out again on each change.
function Loading({ children, label }: { children?: ReactNode; label: string }) {
  const status = (
    <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
      <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
      {label}
    </p>
  );

  if (!children) {
    return status;
  }

  return (
    <div className="grid gap-1.5">
      {status}
      <div className="grid justify-items-start gap-1 pl-6 text-xs text-muted-foreground">{children}</div>
    </div>
  );
}
