import {
  CircleCheck,
  ExternalLink,
  LoaderCircle,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";

import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ElapsedTime, TimeAgo } from "@/components/ui/elapsed-time";
import { WorkLocation } from "@/components/ui/work-location";
import { summarizeStatusMessage, videoOnlyFailure } from "@/features/drafts/kyron-drafts/build-report";
import { GENERATING_HINT } from "@/features/drafts/kyron-drafts/elapsed";
import type { DraftPollingState } from "@/features/drafts/kyron-drafts/types";
import { DraftStatusBadge } from "@/features/drafts/shared/components/draft-status-badge";
import { getPollingDraftDisplayStatus } from "@/features/drafts/shared/status";
import Link from "next/link";

import { DeleteWorkspaceButton } from "@/features/drafts/workspaces/components/delete-workspace-button";
import { KyronBuildReport } from "@/features/drafts/workspaces/components/kyron-build-report";
import type { WorkspaceAutosaveState } from "@/features/drafts/workspaces/hooks/use-workspace-autosave";
import { draftWorkLocation } from "@/lib/work-location";
import type { DraftWorkspace } from "@/types/api";

type WorkspaceStatusPanelProps = {
  autosaveState: WorkspaceAutosaveState;
  includeInCalibration: boolean;
  onCalibrationSelectionChange: (selected: boolean) => void;
  onCheckNow: () => void;
  onDeleted: () => void;
  onSubmit: () => void;
  // Shown when the quality check blocked submission; submits with an override.
  onSubmitAnyway?: () => void;
  pollingState: DraftPollingState;
  ready: boolean;
  submissionBusy: boolean;
  submissionError: string | null;
  // When the current submit began (ms), for its running clock.
  submittingSince?: number | null;
  workspace: DraftWorkspace;
};

export function WorkspaceStatusPanel({
  autosaveState,
  includeInCalibration,
  onCalibrationSelectionChange,
  onCheckNow,
  onDeleted,
  onSubmit,
  onSubmitAnyway,
  pollingState,
  ready,
  submissionBusy,
  submissionError,
  submittingSince = null,
  workspace,
}: WorkspaceStatusPanelProps) {
  if (workspace.kyronDraftId) {
    return (
      <SubmittedDraftStatus
        onCheckNow={onCheckNow}
        onDeleted={onDeleted}
        pollingState={pollingState}
        workspace={workspace}
      />
    );
  }

  const saved = !["pending", "saving", "error"].includes(
    autosaveState.phase,
  );
  const canSubmit = ready && saved && !submissionBusy;

  return (
    <Card className="sticky top-20 min-w-0 gap-0 py-0">
      <CardHeader className="flex flex-row items-center justify-between border-b border-border/80 px-5 py-4">
        <CardTitle className="text-base font-medium">Draft readiness</CardTitle>
        <DraftStatusBadge
          status={workspace.status === "error" ? "attention" : "editing"}
        />
      </CardHeader>
      <CardContent className="grid gap-5 px-5 py-5">
        <div className="grid gap-3">
          <ReadinessItem complete>
            Source information is optional
          </ReadinessItem>
          <ReadinessItem complete={ready}>
            Course setup is complete
          </ReadinessItem>
          <ReadinessItem complete={saved}>
            Latest changes are saved
          </ReadinessItem>
        </div>

        {submissionError || workspace.status === "error" ? (
          <p className="rounded-lg bg-destructive/5 p-3 text-sm leading-relaxed text-destructive" role="alert">
            {submissionError || workspace.statusMessage}
          </p>
        ) : null}

        {onSubmitAnyway ? (
          <Button
            className="w-full"
            disabled={submissionBusy}
            onClick={onSubmitAnyway}
            type="button"
            variant="outline"
          >
            Submit anyway
          </Button>
        ) : null}

        {workspace.courseSetupCalibration ? (
          <label className="flex cursor-pointer items-start gap-3 rounded-lg bg-muted/45 p-3">
            <input
              checked={includeInCalibration}
              className="mt-0.5 size-4 shrink-0 accent-primary"
              disabled={submissionBusy}
              onChange={(event) =>
                onCalibrationSelectionChange(event.currentTarget.checked)
              }
              type="checkbox"
            />
            <span className="grid gap-1">
              <span className="text-sm font-semibold">
                Use this setup as a calibration example
              </span>
              <span className="text-xs leading-relaxed text-muted-foreground">
                Save the AI recommendation and final submitted setup to help
                improve future course setup suggestions.
              </span>
            </span>
          </label>
        ) : null}

        <div className="grid gap-2">
          <Button
            className="w-full font-semibold"
            disabled={!canSubmit}
            onClick={onSubmit}
            type="button"
          >
            {submissionBusy ? (
              <>
                <LoaderCircle aria-hidden="true" className="animate-spin" />
                Checking and creating draft…
                <ElapsedTime className="font-normal opacity-80" since={submittingSince} />
              </>
            ) : (
              "Create course draft"
            )}
          </Button>
          {submissionBusy ? (
            <WorkLocation location={draftWorkLocation("submitting")} />
          ) : null}
        </div>

        {!ready ? (
          <p className="text-xs leading-relaxed text-muted-foreground">
            Complete the title, description, learning objective, and audience
            before creating the draft.
          </p>
        ) : null}

        {!submissionBusy &&
        (workspace.status === "editing" || workspace.status === "error") ? (
          <div className="flex justify-end border-t border-border pt-4">
            <DeleteWorkspaceButton
              label="Delete workspace"
              onDeleted={onDeleted}
              workspaceId={workspace.id}
            />
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function SubmittedDraftStatus({
  onCheckNow,
  onDeleted,
  pollingState,
  workspace,
}: {
  onCheckNow: () => void;
  onDeleted: () => void;
  pollingState: DraftPollingState;
  workspace: DraftWorkspace;
}) {
  const draft = pollingState.draft;
  const displayStatus = getPollingDraftDisplayStatus(pollingState.phase);

  return (
    <Card className="sticky top-20 min-w-0 gap-0 py-0">
      <CardHeader className="flex flex-row items-center justify-between border-b border-border/80 px-5 py-4">
        <CardTitle className="text-base font-medium">Draft status</CardTitle>
        <DraftStatusBadge status={displayStatus} />
      </CardHeader>
      <CardContent className="grid gap-5 px-5 py-5">
        <div className="grid gap-2">
          <h2 className="text-lg font-bold">
            {(pollingState.phase === "generating" ? buildHeading(draft) : null) ??
              (pollingState.phase === "generation_error" && videoOnlyFailure(draft?.generation?.check ?? null)
                ? "Course built; Kyron's videos failed"
                : statusHeading(pollingState.phase))}
          </h2>
          <p className="max-h-40 overflow-y-auto text-sm leading-relaxed break-words whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
            {summarizeStatusMessage(statusMessage(pollingState, workspace))}
          </p>
          {draft?.status === "started" ? (
            <GeneratingProgress checkedAt={pollingState.lastCheckedAt} startedAt={draft.createdAt} />
          ) : null}
          {draft && pollingState.phase !== "unavailable" && pollingState.phase !== "request_error" ? (
            <KyronBuildReport draft={draft} onReviewStarted={onCheckNow} workspaceId={workspace.id} />
          ) : null}
        </div>

        {draft &&
        (pollingState.phase === "complete" ||
          pollingState.phase === "generation_error") ? (
          <div className="grid gap-3">
            <div className="grid gap-2">
              {pollingState.phase === "complete" ? (
                <Link
                  className={buttonVariants({ className: "min-h-10" })}
                  href={`/drafts/${workspace.id}/review`}
                >
                  Check content and scenes
                </Link>
              ) : null}
              <a
                className={buttonVariants({
                  className: "min-h-10",
                  variant: "outline",
                })}
                href={draft.previewUrl}
                rel="noreferrer"
                target="_blank"
              >
                Preview
                <ExternalLink aria-hidden="true" />
              </a>
              <a
                className={buttonVariants({ className: "min-h-10", variant: "outline" })}
                href={draft.editorUrl}
                rel="noreferrer"
                target="_blank"
              >
                Open editor
                <ExternalLink aria-hidden="true" />
              </a>
            </div>
            <Button
              className="w-fit"
              onClick={onCheckNow}
              size="sm"
              type="button"
              variant="ghost"
            >
              <RefreshCw
                aria-hidden="true"
                className={pollingState.checking ? "animate-spin" : undefined}
              />
              Check status again
            </Button>
          </div>
        ) : (
          <Button
            className="min-h-10 w-fit"
            disabled={pollingState.phase === "checking"}
            onClick={onCheckNow}
            type="button"
            variant="outline"
          >
            <RefreshCw
              aria-hidden="true"
              className={pollingState.checking ? "animate-spin" : undefined}
            />
            Check now
          </Button>
        )}

        <div className="border-t border-border pt-4 text-xs text-muted-foreground">
          <p>Draft {workspace.kyronDraftId}</p>
          {pollingState.lastCheckedAt ? (
            <p className="mt-1">
              Checked <TimeAgo at={pollingState.lastCheckedAt} />
            </p>
          ) : null}
        </div>

        {pollingState.phase === "unavailable" ? (
          <div className="flex justify-end border-t border-border pt-4">
            <DeleteWorkspaceButton
              label="Delete workspace"
              onDeleted={onDeleted}
              workspaceId={workspace.id}
            />
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function ReadinessItem({
  children,
  complete,
}: {
  children: React.ReactNode;
  complete: boolean;
}) {
  return (
    <p className="flex items-center gap-2 text-sm">
      {complete ? (
        <CircleCheck aria-hidden="true" className="size-4 shrink-0" />
      ) : (
        <TriangleAlert
          aria-hidden="true"
          className="size-4 shrink-0 text-warning"
        />
      )}
      {children}
    </p>
  );
}

// The build clock runs from Kyron's start time on its own, so it keeps
// ticking between status checks.
function GeneratingProgress({ checkedAt, startedAt }: { checkedAt: Date | null; startedAt: string }) {
  const hasStart = Number.isFinite(Date.parse(startedAt));

  return (
    <div className="grid gap-1.5 text-xs text-muted-foreground">
      <WorkLocation location={draftWorkLocation("building")} />
      <p>
        {hasStart ? (
          <>
            Building for <ElapsedTime since={startedAt} />
          </>
        ) : (
          "Building"
        )}
        {checkedAt ? (
          <>
            {" "}
            · checked <TimeAgo at={checkedAt} />
          </>
        ) : null}
      </p>
      <p>{GENERATING_HINT}</p>
    </div>
  );
}

// While Kyron still says it is building: a stuck build or one already showing
// errors is named as such.
function buildHeading(draft: DraftPollingState["draft"]): string | null {
  if (draft?.status !== "started" || !draft.generation) {
    return null;
  }

  if ((draft.generation.check?.failed.length ?? 0) > 0) {
    return "Kyron reported problems";
  }

  return draft.generation.stalled ? "Kyron seems stuck" : null;
}

function statusHeading(phase: DraftPollingState["phase"]): string {
  // QA may still be checking the content and scenes; the step bar says where.
  if (phase === "complete") {
    return "Course built";
  }

  if (phase === "generation_error") {
    return "Generation needs attention";
  }

  if (phase === "unavailable") {
    return "Not found in Kyron";
  }

  if (phase === "request_error") {
    return "Status unavailable";
  }

  return "Generating course draft";
}

function statusMessage(
  pollingState: DraftPollingState,
  workspace: DraftWorkspace,
): string {
  if (pollingState.phase === "unavailable") {
    return "This draft could not be found in Kyron. It may have been deleted or is no longer accessible.";
  }

  return (
    pollingState.errorMessage ||
    pollingState.draft?.statusMessage ||
    workspace.statusMessage ||
    "Checking the latest generation status."
  );
}
