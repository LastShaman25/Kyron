"use client";

import { LoaderCircle, RefreshCw } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { messageFromError } from "@/features/qa/labels";

// "Run QA again" on a stopped or failed check: starts a fresh check of the
// course, and says so above the button if it could not. Meant for a grid.
export function RerunButton({ onRerun, runId }: { onRerun: (runId: string) => Promise<void>; runId: string }) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function rerun() {
    setWorking(true);
    setError(null);

    try {
      await onRerun(runId);
    } catch (rerunError) {
      setError(messageFromError(rerunError, "QA could not be started again."));
    } finally {
      setWorking(false);
    }
  }

  return (
    <>
      {error ? <span>{error}</span> : null}
      <span>
        <Button disabled={working} onClick={() => void rerun()} size="sm" type="button" variant="outline">
          {working ? <LoaderCircle aria-hidden="true" className="animate-spin" /> : <RefreshCw aria-hidden="true" />}
          Run QA again
        </Button>
      </span>
    </>
  );
}
