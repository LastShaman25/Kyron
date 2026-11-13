"use client";

import { ImageIcon, RefreshCw } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";

type PictureState = "hidden" | "loading" | "shown" | "failed";

// A picture loaded only when the person asks for it: a scene's picture is
// read from Kyron each time it is first opened, so nothing is fetched for
// scenes nobody looks at.
export function PictureToggle({ alt, label, src }: { alt: string; label: string; src: string }) {
  const [state, setState] = useState<PictureState>("hidden");
  const [attempt, setAttempt] = useState(0);

  if (state === "hidden") {
    return (
      <div>
        <Button onClick={() => setState("loading")} size="xs" type="button" variant="outline">
          <ImageIcon aria-hidden="true" />
          {label}
        </Button>
      </div>
    );
  }

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={() => setState("hidden")} size="xs" type="button" variant="ghost">
          {label.replace(/^Show/, "Hide")}
        </Button>
        {state === "loading" ? (
          <span className="text-xs text-muted-foreground" role="status">
            Loading the picture…
          </span>
        ) : null}
        {state === "failed" ? (
          <>
            <span className="text-xs text-destructive" role="alert">
              The picture could not be loaded.
            </span>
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
          </>
        ) : null}
      </div>
      {state === "failed" ? null : (
        // A plain <img>: the picture comes from a signed-in, private route,
        // which next/image would fetch and cache on the server instead.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          alt={alt}
          className={state === "shown" ? "h-auto w-full max-w-2xl rounded-md border border-border/80" : "hidden"}
          // A new address on "Try again", so the browser asks the server again.
          key={attempt}
          onError={() => setState("failed")}
          onLoad={() => setState("shown")}
          src={attempt > 0 ? `${src}${src.includes("?") ? "&" : "?"}try=${attempt}` : src}
        />
      )}
    </div>
  );
}
