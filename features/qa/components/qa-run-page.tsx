"use client";

import { LoaderCircle } from "lucide-react";

import { InlineNotice } from "@/components/ui/inline-notice";
import { QaAuditPanel } from "@/features/qa/components/qa-audit-panel";
import { QaContentVersionsPanel } from "@/features/qa/components/qa-content-versions";
import { QaCourseReport } from "@/features/qa/components/qa-course-report";
import { QaCoveragePanel } from "@/features/qa/components/qa-coverage-panel";
import { QaFindingList } from "@/features/qa/components/qa-finding-list";
import { QaHumanChecksPanel } from "@/features/qa/components/qa-human-checks-panel";
import { QaMediaPanel } from "@/features/qa/components/qa-media-panel";
import { QaReferencesPanel } from "@/features/qa/components/qa-references-panel";
import { QaRenderPanel } from "@/features/qa/components/qa-render-panel";
import { QaRunActivity } from "@/features/qa/components/qa-run-activity";
import { QaRunSummary } from "@/features/qa/components/qa-run-summary";
import { useQaRun } from "@/features/qa/hooks/use-qa-run";
import { isKyronLesson } from "@/features/qa/labels";

export function QaRunPage({ isAdmin, runId }: { isAdmin: boolean; runId: string }) {
  const { applyDetail, nextCheckAt, state } = useQaRun(runId);

  if (state.status === "loading") {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
        <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
        Loading the QA run…
      </p>
    );
  }

  if (state.status === "error") {
    return <InlineNotice tone="error">{state.message}</InlineNotice>;
  }

  const { detail } = state;
  const { run, snapshot } = detail;
  // QA's results on a lesson it read; the render side only for generated
  // Kyron courses, the only lessons that wait for an approval to render.
  const lessonSnapshot = run.target === "lesson" ? snapshot : null;
  const kyronLesson = isKyronLesson(run);
  const hasHumanChecks = run.humanChecks.length > 0;

  return (
    <div className="grid gap-6">
      <QaRunSummary detail={detail} nextCheckAt={nextCheckAt} onChanged={applyDetail} />
      {state.advanceError ? (
        <InlineNotice tone="warning">
          {state.advanceError} Retrying automatically.
        </InlineNotice>
      ) : null}
      {run.audit.required ? (
        <QaAuditPanel isAdmin={isAdmin} onChanged={applyDetail} run={run} />
      ) : null}
      {lessonSnapshot ? <QaCourseReport detail={detail} /> : null}
      {kyronLesson ? <QaRenderPanel detail={detail} onChanged={applyDetail} /> : null}
      <QaFindingList detail={detail} isAdmin={isAdmin} onChanged={applyDetail} />
      <QaCoveragePanel detail={detail} />
      <div className={hasHumanChecks ? "grid gap-6 lg:grid-cols-2" : "grid gap-6"}>
        <QaMediaPanel detail={detail} onChanged={applyDetail} />
        {hasHumanChecks ? <QaHumanChecksPanel isAdmin={isAdmin} onChanged={applyDetail} run={run} /> : null}
      </div>
      {lessonSnapshot ? <QaReferencesPanel references={lessonSnapshot.references} /> : null}
      <QaContentVersionsPanel detail={detail} />
      <QaRunActivity detail={detail} />
    </div>
  );
}
