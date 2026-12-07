import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ElapsedTime } from "@/components/ui/elapsed-time";
import { WorkLocation } from "@/components/ui/work-location";
import { StageBadge } from "@/features/qa/components/qa-badges";
import { ACTIVE_STAGES, DOMAIN_LABELS, formatDateTime, TARGET_LABELS } from "@/features/qa/labels";
import { qaRunLocation } from "@/lib/work-location";
import type { QaRunSummary } from "@/types/api";

export function QaRunList({ runs }: { runs: QaRunSummary[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Recent quality checks</CardTitle>
      </CardHeader>
      <CardContent>
        {runs.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No checks yet. Generating a course setup on a draft workspace starts one automatically.
          </p>
        ) : (
          <ul className="grid divide-y divide-border/80">
            {runs.map((run) => (
              <RunRow key={run.id} run={run} />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function RunRow({ run }: { run: QaRunSummary }) {
  // A running check says where its current step happens and for how long;
  // a finished or waiting one keeps its badge only.
  const active = ACTIVE_STAGES.has(run.stage);

  return (
    <li className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="grid min-w-0 gap-1">
        <p className="truncate font-medium">{run.title}</p>
        <p className="text-xs text-muted-foreground">
          {TARGET_LABELS[run.target]} · {DOMAIN_LABELS[run.domain]} · {formatDateTime(run.createdAt)}
        </p>
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <StageBadge busy={active} run={run} stage={run.stage} />
          <span className="text-muted-foreground">
            {run.blockingFindings} blocking of {run.totalFindings} finding(s)
          </span>
        </p>
        {active ? (
          <>
            <WorkLocation location={qaRunLocation(run)} />
            <p className="text-xs text-muted-foreground">
              {run.stageMessage}
              <span className="whitespace-nowrap">
                {" · "}
                <ElapsedTime since={run.stageSince} />
              </span>
            </p>
          </>
        ) : null}
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        {run.workspaceId ? (
          <Link
            className={buttonVariants({ size: "sm", variant: "ghost" })}
            href={`/drafts/${run.workspaceId}`}
          >
            Open workspace
          </Link>
        ) : null}
        <Link className={buttonVariants({ size: "sm", variant: "outline" })} href={`/qa/runs/${run.id}`}>
          View report
        </Link>
      </div>
    </li>
  );
}
