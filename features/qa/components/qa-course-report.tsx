import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { BeforeAfter } from "@/features/template-review/components/before-after";
import {
  assetReviewHref,
  buildModuleReport,
  type ReportFix,
  type ReportNote,
  type ReportNotFixed,
  type ReportTopic,
} from "@/features/template-review/report";
import { formatMinutes, LENGTH_LEVEL_LABELS } from "@/lib/length-targets";
import type { QaRunDetailResponse } from "@/types/api";

// QA's report on a generated course, on the QA record: each topic's video
// length, what QA fixed (before and after), what a re-check resolved, minor
// findings it noted, and what QA did not fix. The course content itself is
// on the "Check content & scenes" page, which the asset names link to.
export function QaCourseReport({ detail }: { detail: QaRunDetailResponse }) {
  const report = buildModuleReport(detail);
  // Only a generated Kyron course has a "Check content & scenes" page.
  const workspaceId = detail.run.source === "kyron_mcp" ? detail.run.workspaceId : null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Course report</CardTitle>
        <CardDescription>
          How long each topic&apos;s video runs, what QA fixed, and what it did not fix. Video lengths are estimated
          from the narration until the video is rendered.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6">
        <TopicLengths topics={report.topics} workspaceId={workspaceId} />
        <FixedSection fixed={report.fixed} noted={report.noted} resolved={report.resolved} />
        <section className="grid gap-3">
          <h3 className="text-sm font-semibold">Not fixed by QA ({report.notFixed.length})</h3>
          <NotFixedList empty="QA left nothing unfixed." items={report.notFixed} />
        </section>
      </CardContent>
    </Card>
  );
}

function TopicLengths({ topics, workspaceId }: { topics: ReportTopic[]; workspaceId: string | null }) {
  if (topics.length === 0) {
    return <p className="text-sm text-muted-foreground">The course has no assets yet.</p>;
  }

  return (
    <section className="grid gap-3">
      <h3 className="text-sm font-semibold">Assets by topic</h3>
      {topics.map((topic) => (
        <div className="grid gap-2 rounded-lg border border-border/80 p-3" key={topic.key}>
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-medium">{topic.topic}</p>
            {topic.video ? (
              <Badge variant="info">
                Video {formatMinutes(topic.video.minutes)} · {LENGTH_LEVEL_LABELS[topic.video.category]}
              </Badge>
            ) : null}
          </div>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="py-1 pr-3 font-medium">Asset</th>
                <th className="py-1 font-medium">Type</th>
              </tr>
            </thead>
            <tbody>
              {topic.assets.map((asset) => (
                <tr className="border-t border-border/60" key={asset.activityId}>
                  <td className="py-1.5 pr-3">
                    {workspaceId ? (
                      <Link
                        className="text-primary underline-offset-4 hover:underline"
                        href={assetReviewHref(workspaceId, asset.activityId)}
                      >
                        {asset.title}
                      </Link>
                    ) : (
                      asset.title
                    )}
                  </td>
                  <td className="py-1.5 text-muted-foreground">{asset.kindLabel}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      {workspaceId ? (
        <p className="text-xs text-muted-foreground">Each asset name opens it on the course&apos;s Check content &amp; scenes page.</p>
      ) : null}
    </section>
  );
}

// What QA fixed, what a re-check resolved, and the minor findings it noted.
function FixedSection({ fixed, noted, resolved }: { fixed: ReportFix[]; noted: ReportNote[]; resolved: ReportFix[] }) {
  return (
    <section className="grid gap-3">
      <h3 className="text-sm font-semibold">What QA found and fixed ({fixed.length})</h3>
      {fixed.length === 0 ? <p className="text-sm text-muted-foreground">QA did not need to change anything.</p> : null}
      {fixed.map((fix) => (
        <FixCard fix={fix} key={fix.id} />
      ))}
      {resolved.length > 0 ? (
        <FixList fixes={resolved} summary={`Resolved on re-check, no change needed (${resolved.length})`} />
      ) : null}
      {noted.length > 0 ? <FixList fixes={noted} summary={`Also noted, minor and not changed (${noted.length})`} /> : null}
    </section>
  );
}

// One fix, with every check that found it and each change shown once.
function FixCard({ fix }: { fix: ReportFix }) {
  return (
    <article className="grid gap-2 rounded-lg border border-border/80 p-3">
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <Badge variant="success">Fixed</Badge>
        <span className="font-medium">{fix.titles.join(" + ")}</span>
        <span className="text-muted-foreground">· {fix.where}</span>
      </p>
      {fix.titles.length > 1 ? <p className="text-xs text-muted-foreground">Found by {fix.titles.length} checks</p> : null}
      {fix.reasons.map((reason) => (
        <p className="text-sm text-muted-foreground" key={reason}>
          {reason}
        </p>
      ))}
      {fix.changes.map((change, index) => (
        <BeforeAfter after={change.after} before={change.before} key={`${change.activityId}-${change.fieldPath}-${index}`} />
      ))}
    </article>
  );
}

function FixList({ fixes, summary }: { fixes: Array<ReportFix & { note?: string }>; summary: string }) {
  return (
    <details className="rounded-lg border border-border/80 px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium">{summary}</summary>
      <ul className="mt-2 grid gap-2">
        {fixes.map((item) => (
          <li className="grid gap-0.5" key={item.id}>
            <span>
              <span className="font-medium">{item.titles.join(" + ")}</span>
              <span className="text-muted-foreground"> · {item.where}: {item.reasons.join(" ")}</span>
            </span>
            {item.note ? <span className="text-xs text-muted-foreground">Why it was not changed: {item.note}</span> : null}
          </li>
        ))}
      </ul>
    </details>
  );
}

// What QA did not fix or could not check, each with the reason.
function NotFixedList({ empty, items }: { empty: string; items: ReportNotFixed[] }) {
  if (items.length === 0) {
    return <p className="text-sm text-muted-foreground">{empty}</p>;
  }

  return (
    <ul className="grid gap-2">
      {items.map((item) => (
        <li className="grid gap-1 rounded-lg border border-warning/30 bg-warning/5 p-3 text-sm" key={item.id}>
          <span className="font-medium">
            {item.title} <span className="font-normal text-muted-foreground">· {item.where}</span>
          </span>
          <span className="text-muted-foreground">{item.reason}</span>
        </li>
      ))}
    </ul>
  );
}
