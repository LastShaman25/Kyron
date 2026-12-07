import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  after: vi.fn(),
  complete: vi.fn(async () => undefined),
  restart: vi.fn(async () => ({ started: 2, left: 0 })),
  logEvent: vi.fn(async () => undefined),
}));
const admin = vi.hoisted(() => ({ id: "admin-1", name: "Admin", email: "admin@example.com", role: "admin" as const }));

vi.mock("server-only", () => ({}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: mocks.after,
}));
vi.mock("@/server/identity/current-user", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/identity/current-user")>()),
  requireCurrentUserRole: async () => admin,
}));
vi.mock("@/server/kyron-mcp/service", () => ({
  completeKyronAuthorization: mocks.complete,
  PENDING_AUTHORIZATION_COOKIE: "kyron_oauth_pending",
  PENDING_AUTHORIZATION_COOKIE_PATH: "/api/kyron-mcp/oauth",
}));
vi.mock("@/server/qa/service", () => ({ restartChecksStoppedForKyronSignIn: mocks.restart }));
vi.mock("@/server/logging/writer", () => ({ logEvent: mocks.logEvent }));

import { NextRequest } from "next/server";

import { GET } from "@/app/api/kyron-mcp/oauth/callback/route";
import { KyronMcpError } from "@/server/kyron-mcp/errors";

const callback = (query: string) => new NextRequest(`http://localhost:3000/api/kyron-mcp/oauth/callback?${query}`);

// What the route handed to after(), run as Next.js would once the response is sent.
async function runAfterResponse() {
  const [task] = mocks.after.mock.calls.at(-1) as [() => Promise<void>];

  return task();
}

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  consoleError.mockRestore();
});

describe("finishing the Kyron sign-in", () => {
  it("sends the admin back at once, then starts the QA checks that stopped without Kyron", async () => {
    const before = Date.now();
    const response = await GET(callback("code=abc&state=xyz"));

    expect(response.headers.get("location")).toBe("http://localhost:3000/kyron?connected=1");
    expect(mocks.complete).toHaveBeenCalledWith(expect.objectContaining({ code: "abc", state: "xyz", user: admin }));
    // Nothing starts before the response; it is handed to after().
    expect(mocks.restart).not.toHaveBeenCalled();
    expect(mocks.after).toHaveBeenCalledTimes(1);

    await runAfterResponse();

    // Up to 20, and none begun after 3 minutes, well inside the route's 300 s.
    const [{ deadline, limit }] = mocks.restart.mock.calls[0] as unknown as [{ deadline: number; limit: number }];

    expect(limit).toBe(20);
    expect(deadline - before).toBeGreaterThanOrEqual(180_000);
    expect(deadline - Date.now()).toBeLessThanOrEqual(180_000);
  });

  it("starts nothing when the sign-in did not finish", async () => {
    mocks.complete.mockRejectedValueOnce(
      new KyronMcpError("KYRON_MCP_NOT_CONNECTED", "The Kyron sign-in expired or did not match this browser. Try connecting again."),
    );

    const failed = await GET(callback("code=abc&state=xyz"));

    expect(failed.headers.get("location")).toContain("/kyron?error=");

    const refused = await GET(callback("error=access_denied"));

    expect(refused.headers.get("location")).toContain("/kyron?error=");
    expect(mocks.after).not.toHaveBeenCalled();
    expect(mocks.restart).not.toHaveBeenCalled();
  });

  it("logs, without failing, when the stopped checks could not be looked up", async () => {
    mocks.restart.mockRejectedValueOnce(new Error("database unreachable"));

    await GET(callback("code=abc&state=xyz"));

    await expect(runAfterResponse()).resolves.toBeUndefined();
    expect(mocks.logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "qa.restart_failed",
        level: "warn",
        message: expect.stringContaining("database unreachable"),
        actorId: admin.id,
      }),
    );
  });
});
