import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Draft } from "@/types/api";

const mocks = vi.hoisted(() => ({
  user: { id: "owner-1", name: "Owner", email: "o@example.com", role: "developer" as const },
  // Saved drafts by owner id.
  saved: {} as Record<string, number[]>,
  // Workspace owner by Kyron draft id.
  workspaceOwners: {} as Record<number, string>,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/server/logging/writer", () => ({ logEvent: vi.fn(), recordLlmUsage: vi.fn() }));
vi.mock("@/server/identity/current-user", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/identity/current-user")>()),
  getCurrentUser: vi.fn(async () => mocks.user),
}));
vi.mock("@/server/drafts/kyron-drafts/repository", () => ({
  claimNextBuildCheck: vi.fn(),
  getDraftGenerationRecord: vi.fn(async () => null),
  listDraftsByIds: vi.fn(async (userId: string, ids: number[]) =>
    ids.filter((id) => mocks.saved[userId]?.includes(id)).map((id) => ({ id })),
  ),
  listDraftsByUser: vi.fn(),
  listDraftsForSynchronization: vi.fn(),
  listGeneratingDrafts: vi.fn(),
  markDraftAvailabilityUnknown: vi.fn(),
  markDraftUnavailable: vi.fn(),
  saveBuildCheck: vi.fn(),
  saveDraft: vi.fn(),
}));
vi.mock("@/server/drafts/workspaces/repository", () => ({
  findWorkspaceOwnerByKyronDraftId: vi.fn(async (id: number) =>
    mocks.workspaceOwners[id] ? { workspaceId: `ws-${id}`, ownerId: mocks.workspaceOwners[id] } : null,
  ),
  getDraftWorkspaceById: vi.fn(),
}));
vi.mock("@/server/kyron/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/kyron/client")>()),
  getKyronLessonCollection: vi.fn(async (id: number) => ({ id })),
  createKyronLessonCollection: vi.fn(),
}));
vi.mock("@/server/kyron/normalize", () => ({
  toDraft: (collection: { id: number }): Draft =>
    ({
      id: collection.id,
      name: "PDEs",
      status: "started",
      statusMessage: "",
      previewUrl: "",
      editorUrl: "",
      createdAt: "2026-11-14T00:00:00.000Z",
      updatedAt: "2026-11-14T00:00:00.000Z",
    }) as Draft,
}));
vi.mock("@/server/qa/service", () => ({
  draftTemplateChecked: vi.fn(async () => false),
  queueQaForCompletedDraft: vi.fn(),
}));
vi.mock("@/server/qa/kyron-lesson", () => ({ readKyronBuildProblems: vi.fn() }));
vi.mock("@/server/kyron-mcp/token-store", () => ({ readKyronConnection: vi.fn() }));

import { GET } from "@/app/api/drafts/[id]/route";
import { saveDraft } from "@/server/drafts/kyron-drafts/repository";
import { getCurrentUser, AuthenticationRequiredError } from "@/server/identity/current-user";
import { getKyronLessonCollection } from "@/server/kyron/client";

const context = (id: string) => ({ params: Promise.resolve({ id }) });
const request = (id: string) => new Request(`http://localhost:3000/api/drafts/${id}`);

beforeEach(() => {
  mocks.saved = { "owner-1": [14859] };
  mocks.workspaceOwners = { 14859: "owner-1", 14860: "owner-1", 14000: "someone-else" };
  vi.mocked(getCurrentUser).mockImplementation(async () => mocks.user);
});

describe("a draft's status, for its owner only", () => {
  it("syncs the caller's own draft, saved or from one of their workspaces", async () => {
    for (const id of ["14859", "14860"]) {
      const response = await GET(request(id), context(id));

      expect(response.status, id).toBe(200);
      expect((await response.json()).id).toBe(Number(id));
    }

    expect(getKyronLessonCollection).toHaveBeenCalledTimes(2);
    // Saved under the caller, who was looked up once per request.
    expect(vi.mocked(saveDraft).mock.calls.map(([, user]) => user.id)).toEqual(["owner-1", "owner-1"]);
  });

  it("answers 404 for someone else's draft, or one the app does not know, without asking Kyron", async () => {
    for (const id of ["14000", "99999"]) {
      const response = await GET(request(id), context(id));

      expect(response.status, id).toBe(404);
      expect((await response.json()).error.code).toBe("NOT_FOUND");
    }

    expect(getKyronLessonCollection).not.toHaveBeenCalled();
    expect(saveDraft).not.toHaveBeenCalled();
  });

  it("answers 401 when the session has ended", async () => {
    vi.mocked(getCurrentUser).mockRejectedValue(new AuthenticationRequiredError());

    const response = await GET(request("14859"), context("14859"));

    expect(response.status).toBe(401);
    expect(getKyronLessonCollection).not.toHaveBeenCalled();
  });
});
