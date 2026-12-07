import type { Draft } from "@/types/api";

export type DraftPollingPhase =
  | "idle"
  | "checking"
  | "generating"
  | "complete"
  | "generation_error"
  | "unavailable"
  | "request_error";

export type DraftPollingState = {
  // A status request is in flight: the first load, a timed poll, or the poll
  // on coming back to the tab.
  checking: boolean;
  draft: Draft | null;
  errorMessage: string | null;
  phase: DraftPollingPhase;
};
