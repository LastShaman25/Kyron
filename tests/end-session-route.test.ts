import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSessionState: vi.fn(),
  logEvent: vi.fn(async () => undefined),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/server/logging/writer", () => ({ logEvent: mocks.logEvent }));
vi.mock("@/server/identity/current-user", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/identity/current-user")>()),
  getSessionState: mocks.getSessionState,
}));

import { NextRequest } from "next/server";

import { GET } from "@/app/api/auth/end-session/route";
import { SESSION_COOKIE_NAME } from "@/server/identity/session-token";

const accountId = "0f6f2d4e-58b5-4c43-9d55-3f1b0c3ad1f2";

function endSessionRequest(withCookie = true) {
  return new NextRequest("http://localhost:3000/api/auth/end-session", {
    headers: withCookie ? { cookie: `${SESSION_COOKIE_NAME}=old-token` } : {},
  });
}

function clearsCookie(response: Response) {
  const setCookie = response.headers.get("set-cookie") ?? "";

  return setCookie.includes(`${SESSION_COOKIE_NAME}=;`) && /expires=Thu, 01 Jan 1970/i.test(setCookie);
}

describe("the end-session route", () => {
  it("sends a session that still works back to the drafts, keeping its cookie", async () => {
    mocks.getSessionState.mockResolvedValue({
      status: "active",
      user: { id: accountId, name: "Dana Reviewer", email: "", role: "developer" },
    });

    const response = await GET(endSessionRequest());

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("http://localhost:3000/drafts");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(mocks.logEvent).not.toHaveBeenCalled();
  });

  it("clears an ended session's cookie and shows the sign-in page with a note", async () => {
    mocks.getSessionState.mockResolvedValue({ status: "ended", reason: "account_disabled", accountId });

    const response = await GET(endSessionRequest());

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("http://localhost:3000/sign-in?ended=1");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(clearsCookie(response)).toBe(true);
    expect(mocks.logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        category: "auth",
        event: "auth.session_ended",
        actorId: accountId,
        data: { reason: "account_disabled" },
      }),
    );
  });

  it("sends a visitor without a cookie to the sign-in page without logging", async () => {
    mocks.getSessionState.mockResolvedValue({ status: "signed_out" });

    const response = await GET(endSessionRequest(false));

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("http://localhost:3000/sign-in?ended=1");
    expect(mocks.logEvent).not.toHaveBeenCalled();
  });

  it("keeps the cookie when the account can't be checked", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.getSessionState.mockRejectedValue(new Error("fetch failed"));

    const response = await GET(endSessionRequest());

    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("set-cookie")).toBeNull();
    await expect(response.json()).resolves.toMatchObject({ error: { retryable: true } });
  });
});
