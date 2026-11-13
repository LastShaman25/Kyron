"use client";

import { ExternalLink, LoaderCircle } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { InlineNotice } from "@/components/ui/inline-notice";
import { describeFailure, studioActivityUrl, videoOnlyFailure } from "@/features/drafts/kyron-drafts/build-report";
import { reviewKyronTemplate } from "@/features/drafts/workspaces/api";
import type { Draft } from "@/types/api";

const MAX_LISTED = 8;

// What the app's read-only checks found in a Kyron build that runs long or
// failed. When Kyron generated the whole template and only its own video
// render failed, the template goes on to QA and the person's review; the
// approved render at the end redoes the videos.
export function KyronBuildReport({
  draft,
  onReviewStarted,
  workspaceId,
}: {
  draft: Draft;
  onReviewStarted: () => void;
  workspaceId: string;
}) {
  const generation = draft.generation;
  const check = generation?.check ?? null;
  const failed = check?.failed ?? [];
  const videosOnly = videoOnlyFailure(check);

  if (!generation || (!generation.stalled && failed.length === 0)) {
    return null;
  }

  return (
    <InlineNotice tone="warning">
      <div className="grid gap-2">
        {generation.stalled ? (
          <p>
            Kyron&apos;s status has not moved for {generation.minutesSinceProgress} minutes; a build usually takes 5–15.
          </p>
        ) : null}
        {videosOnly ? (
          <p>
            Kyron built the course, but its own video render failed for {failed.length}{" "}
            {failed.length === 1 ? "activity" : "activities"}. QA checks the content and scene setup next; then you
            check them and approve. The videos are rendered at the end.
          </p>
        ) : failed.length > 0 && check ? (
          <p className="font-medium">
            Kyron shows errors in {failed.length} of {check.activityCount} activities:
          </p>
        ) : (
          <p>The site looks at Kyron&apos;s activities every few minutes while a build runs long.</p>
        )}
        {failed.length > 0 ? (
          <ul className="grid gap-1">
            {failed.slice(0, MAX_LISTED).map((item) => (
              <li key={item.activityId}>
                <a
                  className="inline-flex items-center gap-1 font-medium underline"
                  href={studioActivityUrl(draft.editorUrl, item.sectionId, item.activityId)}
                  rel="noreferrer"
                  target="_blank"
                >
                  {item.name || `Activity ${item.activityId}`}
                  <ExternalLink aria-hidden="true" className="size-3" />
                </a>{" "}
                — {describeFailure(item)}
              </li>
            ))}
          </ul>
        ) : null}
        {failed.length > MAX_LISTED ? <p>{failed.length - MAX_LISTED} more in Kyron Studio.</p> : null}
        {videosOnly || generation.stalled ? (
          <ReviewTemplateButton onStarted={onReviewStarted} workspaceId={workspaceId} />
        ) : null}
        {check ? (
          <p className="text-xs">
            Checked {new Date(check.checkedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.
          </p>
        ) : null}
      </div>
    </InlineNotice>
  );
}

// Free: a read-only check of the build, then the QA check of the content.
function ReviewTemplateButton({ onStarted, workspaceId }: { onStarted: () => void; workspaceId: string }) {
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleClick() {
    setStarting(true);
    setError(null);

    try {
      await reviewKyronTemplate(workspaceId);
      onStarted();
    } catch (startError) {
      setError(startError instanceof Error ? startError.message : "The QA check could not start.");
    } finally {
      setStarting(false);
    }
  }

  return (
    <div className="grid gap-1">
      <div>
        <Button disabled={starting} onClick={() => void handleClick()} size="sm" type="button" variant="outline">
          {starting ? <LoaderCircle aria-hidden="true" className="animate-spin" /> : null}
          Check content and scenes
        </Button>
      </div>
      {error ? <p className="text-xs">{error}</p> : null}
    </div>
  );
}
