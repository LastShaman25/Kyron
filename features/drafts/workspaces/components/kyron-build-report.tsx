import { ExternalLink } from "lucide-react";

import { InlineNotice } from "@/components/ui/inline-notice";
import { describeFailure, studioActivityUrl } from "@/features/drafts/kyron-drafts/build-report";
import type { Draft } from "@/types/api";

const MAX_LISTED = 8;

// What the app's read-only checks found in a Kyron build that runs long or
// failed: the activities Kyron shows in error, with links into Kyron Studio.
export function KyronBuildReport({ draft }: { draft: Draft }) {
  const generation = draft.generation;
  const check = generation?.check ?? null;
  const failed = check?.failed ?? [];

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
        {failed.length > 0 && check ? (
          <>
            <p className="font-medium">
              Kyron shows errors in {failed.length} of {check.activityCount} activities:
            </p>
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
            {failed.length > MAX_LISTED ? <p>{failed.length - MAX_LISTED} more in Kyron Studio.</p> : null}
          </>
        ) : (
          <p>The site looks at Kyron&apos;s activities every few minutes while a build runs long.</p>
        )}
        {check ? (
          <p className="text-xs">
            Checked {new Date(check.checkedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}. Open
            an activity in Kyron Studio to see or re-render it.
          </p>
        ) : null}
      </div>
    </InlineNotice>
  );
}
