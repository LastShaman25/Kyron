import { describe, expect, it } from "vitest";

import {
  batchItemDetailsHref,
  checkHref,
  draftDetailsHref,
  planHref,
  recordDetailsHref,
} from "@/features/drafts/shared/links";
import type { DisplayDraftStatus } from "@/features/drafts/shared/status";
import type { BatchWorkspaceStatus } from "@/types/api";

const LIST_STATUSES: DisplayDraftStatus[] = ["editing", "generating", "complete", "attention", "not_found"];
const BATCH_STATUSES: BatchWorkspaceStatus[] = [
  "setup_pending",
  "setup_generating",
  "setup_error",
  "ready",
  "submitting",
  "generating",
  "complete",
  "kyron_error",
];

describe("where View details opens a draft", () => {
  it("opens only a built course on Check content & scenes in the drafts list", () => {
    for (const status of LIST_STATUSES) {
      const sent = recordDetailsHref({ status, workspace: { id: "ws-1", kyronDraftId: 14859 } });
      const notSent = recordDetailsHref({ status, workspace: { id: "ws-1", kyronDraftId: null } });

      // Building or failed drafts keep the plan, with its build report.
      expect(sent, status).toBe(status === "complete" ? "/drafts/ws-1/review" : "/drafts/ws-1");
      expect(notSent, status).toBe("/drafts/ws-1");
    }
  });

  it("opens only a built course on Check content & scenes in the batch list", () => {
    for (const status of BATCH_STATUSES) {
      expect(batchItemDetailsHref({ id: "ws-1", kyronDraftId: 14859, status }), status).toBe(
        status === "complete" ? "/drafts/ws-1/review" : "/drafts/ws-1",
      );
      expect(batchItemDetailsHref({ id: "ws-1", kyronDraftId: null, status }), status).toBe("/drafts/ws-1");
    }
  });

  it("needs a Kyron draft for the check page", () => {
    expect(draftDetailsHref({ id: "ws-1", kyronDraftId: 14859 }, true)).toBe(checkHref("ws-1"));
    expect(draftDetailsHref({ id: "ws-1", kyronDraftId: null }, true)).toBe(planHref("ws-1"));
  });

  it("keeps the id inside the address", () => {
    expect(checkHref("a/b?c")).toBe("/drafts/a%2Fb%3Fc/review");
    expect(planHref("a/b?c")).toBe("/drafts/a%2Fb%3Fc");
  });
});
