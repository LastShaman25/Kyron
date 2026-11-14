"use client";

import { RefreshCw } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { pictureAttemptUrl } from "@/features/template-review/course-review-model";
import { cn } from "@/lib/utils";

type PictureState = "loading" | "shown" | "failed";

// A scene's picture, or the template's background page, loaded on its own as
// it scrolls into view. The box keeps a 16:9 shape while it loads, so the page
// does not move under the person reading it, or after a jump to an asset.
// The picture stays rendered (transparent) while it loads: a hidden lazy
// picture would never come into view, so it would never load.
export function CoursePicture({ alt, src }: { alt: string; src: string }) {
  const [state, setState] = useState<PictureState>("loading");
  const [attempt, setAttempt] = useState(0);

  return (
    <div className="relative aspect-video w-full max-w-2xl overflow-hidden rounded-md border border-border/80 bg-muted/60">
      {state === "failed" ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-3 text-center">
          <span className="text-xs text-destructive">The picture could not be loaded.</span>
          <Button
            onClick={() => {
              setAttempt((current) => current + 1);
              setState("loading");
            }}
            size="xs"
            type="button"
            variant="outline"
          >
            <RefreshCw aria-hidden="true" />
            Try again
          </Button>
        </div>
      ) : (
        <>
          {state === "loading" ? (
            <span
              aria-hidden="true"
              className="absolute inset-0 flex items-center justify-center text-xs text-muted-foreground motion-safe:animate-pulse"
            >
              Loading the picture…
            </span>
          ) : null}
          {/* A plain <img>: the picture comes from a signed-in, private route,
              which next/image would fetch and cache on the server instead. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            alt={alt}
            className={cn(
              "relative size-full object-contain transition-opacity motion-reduce:transition-none",
              state === "shown" ? "opacity-100" : "opacity-0",
            )}
            decoding="async"
            // A new address on "Try again", so the browser asks the server again.
            key={attempt}
            loading="lazy"
            onError={() => setState("failed")}
            onLoad={() => setState("shown")}
            src={pictureAttemptUrl(src, attempt)}
          />
        </>
      )}
    </div>
  );
}
