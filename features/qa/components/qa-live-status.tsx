"use client";

import { LoaderCircle } from "lucide-react";

import { ElapsedTime, TimeAgo, TimeUntil } from "@/components/ui/elapsed-time";
import { WorkLocation } from "@/components/ui/work-location";
import { ACTIVE_STAGES } from "@/features/qa/labels";
import { cn } from "@/lib/utils";
import { qaRunLocation } from "@/lib/work-location";
import type { QaRun } from "@/types/api";

// What a QA run is doing right now, kept live: the step with how long it has
// taken, where it is happening, how long QA has been busy and, while Kyron
// renders, when QA last checked and checks next. A run that waits for a
// person shows only "Your turn"; a finished one shows nothing. The clocks are
// timers, so this may sit inside a status notice without being read out every
// second.
export function QaLiveStatus({
  active,
  className,
  nextCheckAt,
  run,
}: {
  // Whether QA still has work; callers with the run's pending steps pass it.
  active?: boolean;
  className?: string;
  nextCheckAt: number | null;
  run: QaRun;
}) {
  const location = qaRunLocation(run);
  const working = active ?? (ACTIVE_STAGES.has(run.stage) || Boolean(run.currentStep));

  if (!working) {
    return location?.place === "person" ? <WorkLocation className={className} location={location} /> : null;
  }

  const renderCheck = run.currentStep === "video_poll";

  return (
    <div className={cn("grid gap-1.5", className)}>
      <p className="flex items-start gap-2">
        <LoaderCircle aria-hidden="true" className="mt-0.5 size-4 shrink-0 animate-spin" />
        <span>
          {run.stageMessage} <ElapsedTime className="text-muted-foreground" since={run.stageSince ?? run.updatedAt} />
        </span>
      </p>
      {/* A run still working is never "Your turn", even before the server
          says which step it is on. */}
      <WorkLocation location={location?.place === "person" ? null : location} />
      <p className="text-xs text-muted-foreground">
        QA running for <ElapsedTime since={run.busySince ?? run.createdAt} />
        {renderCheck ? (
          <>
            {" · "}Checked Kyron <TimeAgo at={run.updatedAt} />
            {nextCheckAt !== null ? (
              <>
                {" · "}next check <TimeUntil at={nextCheckAt} />
              </>
            ) : null}
          </>
        ) : null}
      </p>
    </div>
  );
}
