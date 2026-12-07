"use client";

import { ArrowRight, Check, Download, LoaderCircle, RefreshCw, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useEffect, useEffectEvent, useState, type FormEvent } from "react";

import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { InlineNotice } from "@/components/ui/inline-notice";
import { Textarea } from "@/components/ui/textarea";
import { DraftApiError } from "@/features/drafts/shared/api-response";
import {
  applyWorkspaceSetupSuggestion,
  contentVersionDownloadUrl,
  startWorkspaceSetupCheck,
  submitWorkspaceLessonContent,
} from "@/features/qa/api";
import { SeverityBadge, StageBadge } from "@/features/qa/components/qa-badges";
import { QaLiveStatus } from "@/features/qa/components/qa-live-status";
import { canApplySuggestion, findingOutcome } from "@/features/qa/finding-outcome";
import { useWorkspaceQa } from "@/features/qa/hooks/use-workspace-qa";
import { ACTIVE_STAGES, finalStageMessage, messageFromError } from "@/features/qa/labels";
import type { StepLessonRun } from "@/features/template-review/steps";
import { qaSetupValues, type QaSetupValues } from "@/lib/course-setup-changes";
import type { DraftWorkspace, QaFinding, QaRunDetailResponse, QaWorkspaceQaResponse } from "@/types/api";

const MAX_LISTED_FINDINGS = 6;
// After Kyron finishes, how often to look for the lesson check until it appears.
const WAIT_FOR_LESSON_RUN_MS = 15_000;

type ApplyControls = {
  applyingId: string | null;
  onApply: (findingId: string) => void;
};

export function WorkspaceQaPanel({
  applyBlocked = false,
  beforeApply,
  generated = false,
  onApplyBusyChange,
  onCheckDraft,
  onLessonRunChange,
  onQaSetupValues,
  onSetupCheckingChange,
  onSetupSettled,
  refreshKey,
  workspace,
}: {
  // The editor is saving, submitting or drafting a new plan: no Apply now.
  applyBlocked?: boolean;
  // Saves pending edits before a suggestion is applied, so the server compares
  // against what the person typed and an older copy cannot overwrite the fix.
  beforeApply?: () => Promise<unknown>;
  // True from an Apply click until its run settles, so the editor can keep the
  // form still and no autosave overwrites the applied value.
  onApplyBusyChange?: (busy: boolean) => void;
  // Kyron finished generating the draft.
  generated?: boolean;
  // Re-syncs the draft with Kyron, which starts the lesson check if it was missed.
  onCheckDraft?: () => void;
  // The lesson check once loaded (null: none yet), for the course steps.
  onLessonRunChange?: (run: StepLessonRun | null) => void;
  // The values the QA agent last wrote to the setup, so the plan can tell
  // its fixes from a person's edits.
  onQaSetupValues?: (values: QaSetupValues) => void;
  // Whether the setup check still has work queued, for the course steps.
  onSetupCheckingChange?: (checking: boolean) => void;
  onSetupSettled: () => void;
  refreshKey: number;
  workspace: DraftWorkspace;
}) {
  const [waitKey, setWaitKey] = useState(0);
  const { applyQa, nextCheckAt, state } = useWorkspaceQa(workspace.id, { onSetupSettled, refreshKey: refreshKey + waitKey });
  const setupVersions = state.status === "ready" ? state.qa.setup?.versions : undefined;
  const lessonRunMissing = state.status === "ready" && !state.qa.lesson;
  const reportQaSetupValues = useEffectEvent((versions: NonNullable<typeof setupVersions>) => {
    onQaSetupValues?.(qaSetupValues(versions));
  });
  const checkDraft = useEffectEvent(() => onCheckDraft?.());
  const lessonRun = state.status === "ready" ? (state.qa.lesson?.run ?? null) : undefined;
  const reportLessonRun = useEffectEvent((run: StepLessonRun | null) => onLessonRunChange?.(run));
  const setupChecking = state.status === "ready" && (state.qa.setup?.pendingStepCount ?? 0) > 0;
  const reportSetupChecking = useEffectEvent((checking: boolean) => onSetupCheckingChange?.(checking));

  useEffect(() => {
    if (lessonRun !== undefined) {
      reportLessonRun(lessonRun);
    }
  }, [lessonRun]);

  useEffect(() => {
    reportSetupChecking(setupChecking);
  }, [setupChecking]);

  useEffect(() => {
    if (setupVersions) {
      reportQaSetupValues(setupVersions);
    }
  }, [setupVersions]);

  // Kyron finished but the lesson check is not here yet: reload the checks at
  // once, then keep looking (and re-syncing the draft) until it appears.
  useEffect(() => {
    if (!generated || !lessonRunMissing) {
      return;
    }

    const firstLook = waitKey === 0;
    const timer = window.setTimeout(
      () => {
        if (!firstLook) {
          checkDraft();
        }

        setWaitKey((key) => key + 1);
      },
      firstLook ? 0 : WAIT_FOR_LESSON_RUN_MS,
    );

    return () => window.clearTimeout(timer);
  }, [generated, lessonRunMissing, waitKey]);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck aria-hidden="true" className="size-4 text-muted-foreground" />
          Quality checks
        </CardTitle>
        <CardDescription>
          The QA agent checks the course setup against your sources before Kyron builds it,
          fixes what it safely can, and checks the generated lesson afterwards.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5">
        {state.status === "loading" ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
            Loading quality checks…
          </p>
        ) : null}
        {state.status === "error" ? <InlineNotice tone="error">{state.message}</InlineNotice> : null}
        {state.status === "ready" ? (
          <>
            {state.advanceError ? (
              <InlineNotice tone="warning">{state.advanceError} Retrying automatically.</InlineNotice>
            ) : null}
            <SetupCheckSection
              applyBlocked={applyBlocked}
              beforeApply={beforeApply}
              detail={state.qa.setup}
              nextCheckAt={nextCheckAt.setup}
              onApplyBusyChange={onApplyBusyChange}
              onChanged={applyQa}
              workspace={workspace}
            />
            {workspace.kyronDraftId ? (
              <LessonCheckSection
                detail={state.qa.lesson}
                nextCheckAt={nextCheckAt.lesson}
                onChanged={applyQa}
                workspace={workspace}
              />
            ) : null}
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}

function SetupCheckSection({
  applyBlocked,
  beforeApply,
  detail,
  nextCheckAt,
  onApplyBusyChange,
  onChanged,
  workspace,
}: {
  applyBlocked: boolean;
  beforeApply?: () => Promise<unknown>;
  detail: QaRunDetailResponse | null;
  nextCheckAt: number | null;
  onApplyBusyChange?: (busy: boolean) => void;
  onChanged: (qa: QaWorkspaceQaResponse) => void;
  workspace: DraftWorkspace;
}) {
  const [starting, setStarting] = useState(false);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const editable = !workspace.kyronDraftId;
  const active = detail ? isActive(detail) : false;
  const applyBusy = applyingId !== null || (detail !== null && active && hasPendingSuggestion(detail));
  const reportApplyBusy = useEffectEvent((busy: boolean) => onApplyBusyChange?.(busy));

  useEffect(() => {
    reportApplyBusy(applyBusy);
  }, [applyBusy]);

  async function handleApply(findingId: string) {
    if (applyBlocked) {
      return;
    }

    setApplyingId(findingId);
    setError(null);

    try {
      await beforeApply?.();
      onChanged(await applyWorkspaceSetupSuggestion(workspace.id, findingId));
    } catch (applyError) {
      setError(messageFromError(applyError, "The suggestion could not be applied."));
    } finally {
      setApplyingId(null);
    }
  }

  async function handleCheck() {
    setStarting(true);
    setError(null);

    try {
      onChanged(await startWorkspaceSetupCheck(workspace.id));
    } catch (checkError) {
      setError(messageFromError(checkError, "The check could not start."));
    } finally {
      setStarting(false);
    }
  }

  return (
    <section aria-label="Course setup check" className="grid gap-2">
      <SectionHeading detail={detail} title="Course setup" />
      {detail ? (
        <RunSummary
          apply={
            editable && !active && !starting && !applyBlocked
              ? { applyingId, onApply: (id) => void handleApply(id) }
              : undefined
          }
          detail={detail}
          nextCheckAt={nextCheckAt}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          Runs automatically when a course setup is generated, and again before the Kyron draft is
          created if the setup changed.
        </p>
      )}
      {editable ? (
        <div>
          <Button
            disabled={starting || active || applyingId !== null}
            onClick={() => void handleCheck()}
            size="sm"
            type="button"
            variant="outline"
          >
            {starting ? <LoaderCircle aria-hidden="true" className="animate-spin" /> : <RefreshCw aria-hidden="true" />}
            {detail ? "Check again" : "Check now"}
          </Button>
        </div>
      ) : null}
      {error ? <InlineNotice tone="error">{error}</InlineNotice> : null}
    </section>
  );
}

function LessonCheckSection({
  detail,
  nextCheckAt,
  onChanged,
  workspace,
}: {
  detail: QaRunDetailResponse | null;
  nextCheckAt: number | null;
  onChanged: (qa: QaWorkspaceQaResponse) => void;
  workspace: DraftWorkspace;
}) {
  const waitingForContent = !detail || detail.run.stage === "blocked";
  const latestVersion = detail?.versions[0];

  return (
    <section aria-label="Generated lesson check" className="grid gap-2 border-t border-border/80 pt-4">
      <SectionHeading detail={detail} title="Generated lesson" />
      {detail ? (
        <RunSummary detail={detail} nextCheckAt={nextCheckAt} />
      ) : (
        <p className="text-sm text-muted-foreground">
          Starts automatically when Kyron finishes generating this draft.
        </p>
      )}
      {latestVersion?.status === "proposed" ? (
        <div>
          <a
            className={buttonVariants({ size: "sm", variant: "outline" })}
            href={contentVersionDownloadUrl(latestVersion.id)}
          >
            <Download aria-hidden="true" />
            Download revised lesson (v{latestVersion.versionNumber})
          </a>
        </div>
      ) : null}
      {waitingForContent ? <LessonContentForm onChanged={onChanged} workspaceId={workspace.id} /> : null}
    </section>
  );
}

function LessonContentForm({
  onChanged,
  workspaceId,
}: {
  onChanged: (qa: QaWorkspaceQaResponse) => void;
  workspaceId: string;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    let packet: unknown;

    try {
      packet = JSON.parse(text);
    } catch {
      setErrors(["The lesson content is not valid JSON."]);
      return;
    }

    setSubmitting(true);
    setErrors([]);

    try {
      onChanged(await submitWorkspaceLessonContent(workspaceId, packet));
      setOpen(false);
      setText("");
    } catch (error) {
      setErrors(
        error instanceof DraftApiError && error.fieldErrors?.request
          ? error.fieldErrors.request
          : [messageFromError(error, "The lesson content could not be checked.")],
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (!open) {
    return (
      <div>
        <Button onClick={() => setOpen(true)} size="sm" type="button" variant="outline">
          Paste generated lesson content
        </Button>
      </div>
    );
  }

  return (
    <form className="grid gap-2" onSubmit={(event) => void handleSubmit(event)}>
      <label className="grid gap-1.5 text-sm font-medium" htmlFor={`lesson-content-${workspaceId}`}>
        Generated lesson (JSON)
        <Textarea
          className="min-h-48 font-mono text-xs"
          id={`lesson-content-${workspaceId}`}
          onChange={(event) => setText(event.target.value)}
          placeholder='{ "lesson": { "title": "…" }, "activities": [ … ] }'
          spellCheck={false}
          value={text}
        />
      </label>
      <p className="text-xs text-muted-foreground">
        Copy the activities from Kyron Studio. The workspace sources are added as references
        automatically. The format is described in docs/QA_AGENT_PLAN.md.
      </p>
      {errors.length > 0 ? (
        <InlineNotice tone="error">
          <ul className="grid list-disc gap-0.5 pl-4">
            {errors.slice(0, 8).map((error) => (
              <li key={error}>{error}</li>
            ))}
          </ul>
        </InlineNotice>
      ) : null}
      <div className="flex gap-2">
        <Button disabled={submitting || !text.trim()} size="sm" type="submit">
          {submitting ? <LoaderCircle aria-hidden="true" className="animate-spin" /> : null}
          Check lesson
        </Button>
        <Button onClick={() => setOpen(false)} size="sm" type="button" variant="ghost">
          Cancel
        </Button>
      </div>
    </form>
  );
}

function SectionHeading({ detail, title }: { detail: QaRunDetailResponse | null; title: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="flex items-center gap-2 text-sm font-medium">
        {title}
        {detail ? <StageBadge run={detail.run} stage={detail.run.stage} /> : null}
      </h3>
      {detail ? (
        <Link
          className={buttonVariants({ size: "xs", variant: "ghost" })}
          href={`/qa/runs/${detail.run.id}`}
        >
          Full report
          <ArrowRight aria-hidden="true" />
        </Link>
      ) : null}
    </div>
  );
}

function RunSummary({
  apply,
  detail,
  nextCheckAt,
}: {
  apply?: ApplyControls;
  detail: QaRunDetailResponse;
  nextCheckAt: number | null;
}) {
  const active = isActive(detail);
  const findings = [...detail.run.findings]
    .sort((left, right) => severityRank(left) - severityRank(right))
    .slice(0, MAX_LISTED_FINDINGS);

  return (
    <div className="grid gap-2 text-sm">
      {/* Running: the live step, its clocks and where it runs. Otherwise the
          final message, and "Your turn" when QA waits for the person. */}
      {active ? (
        <QaLiveStatus active className="text-muted-foreground" nextCheckAt={nextCheckAt} run={detail.run} />
      ) : (
        <>
          <p className="text-muted-foreground">{finalStageMessage(detail)}</p>
          <QaLiveStatus active={false} nextCheckAt={null} run={detail.run} />
        </>
      )}
      {findings.length > 0 ? (
        <ul className="grid gap-1.5">
          {findings.map((finding) => (
            <FindingRow apply={apply} detail={detail} finding={finding} key={finding.id} />
          ))}
        </ul>
      ) : null}
      {detail.run.findings.length > MAX_LISTED_FINDINGS ? (
        <p className="text-xs text-muted-foreground">
          {detail.run.findings.length - MAX_LISTED_FINDINGS} more in the full report.
        </p>
      ) : null}
    </div>
  );
}

function FindingRow({
  apply,
  detail,
  finding,
}: {
  apply?: ApplyControls;
  detail: QaRunDetailResponse;
  finding: QaFinding;
}) {
  const criterion = detail.criteria.find((candidate) => candidate.id === finding.criterionId);
  const applying = apply?.applyingId === finding.id;

  return (
    <li className="grid gap-1 rounded-lg border border-border/80 px-3 py-2">
      <p className="flex flex-wrap items-center gap-2">
        <SeverityBadge severity={finding.severity} />
        <span className="font-medium">{criterion?.title ?? finding.criterionId}</span>
        <span className="text-xs text-muted-foreground">{findingOutcome(finding, detail.run, isActive(detail))}</span>
      </p>
      <p className="text-muted-foreground">{finding.rationale}</p>
      {finding.status === "open" && finding.escalationReason ? (
        <p className="text-xs text-muted-foreground">{finding.escalationReason}</p>
      ) : null}
      {finding.proposedPatch ? (
        <div className="flex flex-wrap items-end justify-between gap-2">
          <p className="min-w-0 flex-1 text-xs">
            <span className="text-muted-foreground">{finding.proposedPatch.fieldPath}: </span>
            <span className="line-through decoration-destructive/60">{truncate(finding.proposedPatch.currentValue)}</span>
            {" → "}
            <span>{truncate(finding.proposedPatch.proposedValue)}</span>
          </p>
          {apply && canApplySuggestion(finding) ? (
            <Button
              disabled={apply.applyingId !== null}
              onClick={() => apply.onApply(finding.id)}
              size="xs"
              type="button"
              variant="outline"
            >
              {applying ? <LoaderCircle aria-hidden="true" className="animate-spin" /> : <Check aria-hidden="true" />}
              Apply
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function isActive(detail: QaRunDetailResponse): boolean {
  return detail.pendingStepCount > 0 || ACTIVE_STAGES.has(detail.run.stage);
}

// A suggestion a person applied that the run is still writing or checking.
function hasPendingSuggestion(detail: QaRunDetailResponse): boolean {
  return detail.run.findings.some(
    (finding) =>
      finding.decision?.outcome === "accepted" && (finding.status === "accepted" || finding.status === "open"),
  );
}

function severityRank(finding: QaFinding): number {
  const resolved = ["fixed", "rejected", "waived"].includes(finding.status) ? 3 : 0;

  return resolved + { critical: 0, major: 1, minor: 2 }[finding.severity];
}

function truncate(text: string): string {
  return text.length > 140 ? `${text.slice(0, 139)}…` : text;
}
