import { AppWindow, Cloud, UserRound, type LucideIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { WORK_PLACE_LABELS, type WorkLocationInfo, type WorkPlace } from "@/lib/work-location";

const PLACES: Record<WorkPlace, { icon: LucideIcon; variant: "info" | "neutral" | "warning" }> = {
  kyron: { icon: Cloud, variant: "info" },
  studio: { icon: AppWindow, variant: "neutral" },
  person: { icon: UserRound, variant: "warning" },
};

// Where running work is happening: "In Kyron", "In Course Studio" or "Your
// turn", with what it is doing there. The icon and words carry the meaning,
// not the color alone.
export function WorkLocation({
  className,
  location,
  showNote = true,
  wrap = false,
}: {
  className?: string;
  location: WorkLocationInfo | null | undefined;
  showNote?: boolean;
  // Let the label wrap inside a narrow box (a step card) instead of spilling out.
  wrap?: boolean;
}) {
  if (!location) {
    return null;
  }

  const { icon: Icon, variant } = PLACES[location.place];

  return (
    <span className={cn("inline-flex min-w-0 max-w-full flex-wrap items-center gap-x-1.5 gap-y-1 text-xs", className)}>
      <Badge
        className={wrap ? "h-auto min-h-5 max-w-full shrink justify-start rounded-lg whitespace-normal text-left" : undefined}
        variant={variant}
      >
        <Icon aria-hidden="true" />
        {WORK_PLACE_LABELS[location.place]}
      </Badge>
      {showNote && location.note ? <span className="text-muted-foreground">{location.note}</span> : null}
    </span>
  );
}
