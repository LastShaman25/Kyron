import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  token: undefined as string | undefined,
  rows: (): unknown[] => [],
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: () => (mocks.token === undefined ? undefined : { value: mocks.token }),
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  }),
}));
vi.mock("@/server/db/client", () => ({
  getDatabase: () => () => {
    try {
      return Promise.resolve(mocks.rows());
    } catch (error) {
      return Promise.reject(error);
    }
  },
}));

import {
  AuthenticationRequiredError,
  ForbiddenError,
  getCurrentUser,
  getPageUser,
  getSessionState,
  getWorkspaceAccount,
  requireCurrentUserRole,
  sessionUserFromAccount,
} from "@/server/identity/current-user";
import { LOG_VIEWER_ROLES, TEAM_REVIEWER_ROLES } from "@/lib/roles";
import { createSessionToken, END_SESSION_PATH } from "@/server/identity/session-token";
import type { AccessRole } from "@/types/api";

const secret = "test-session-secret-with-at-least-32-characters";
const accountId = "0f6f2d4e-58b5-4c43-9d55-3f1b0c3ad1f2";
const previousSecret = process.env.SESSION_SECRET;

function accountRow(overrides: Record<string, unknown> = {}) {
  return {
    id: accountId,
    name: "Dana Reviewer",
    email: "dana@example.com",
    role: "developer",
    status: "active",
    session_version: 2,
    ...overrides,
  };
}

async function signIn(sub: string, role: AccessRole, ver: number) {
  mocks.token = await createSessionToken({ sub, role, ver }, secret);
}

beforeEach(() => {
  process.env.SESSION_SECRET = secret;
  mocks.token = undefined;
  mocks.rows = () => [];
});

afterEach(() => {
  if (previousSecret === undefined) {
    delete process.env.SESSION_SECRET;
  } else {
    process.env.SESSION_SECRET = previousSecret;
  }
});

describe("the current user", () => {
  it("is signed out without a cookie", async () => {
    await expect(getSessionState()).resolves.toEqual({ status: "signed_out" });
    await expect(getCurrentUser()).rejects.toBeInstanceOf(AuthenticationRequiredError);
    await expect(getWorkspaceAccount()).resolves.toBeNull();
  });

  it("takes the name, email and role from an active account", async () => {
    await signIn(accountId, "developer", 2);
    mocks.rows = () => [accountRow()];

    await expect(getCurrentUser()).resolves.toEqual({
      id: accountId,
      name: "Dana Reviewer",
      email: "dana@example.com",
      role: "developer",
    });
    await expect(getWorkspaceAccount()).resolves.toEqual({ name: "Dana Reviewer", role: "developer" });
    await expect(getPageUser()).resolves.toMatchObject({ id: accountId });
  });

  it("applies a role change at once, whatever the cookie says", async () => {
    await signIn(accountId, "developer", 2);
    mocks.rows = () => [accountRow({ role: "admin" })];

    await expect(requireCurrentUserRole("admin")).resolves.toMatchObject({ role: "admin" });

    await signIn(accountId, "admin", 2);
    mocks.rows = () => [accountRow({ role: "developer" })];

    await expect(requireCurrentUserRole("admin")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(requireCurrentUserRole("admin", "developer")).resolves.toMatchObject({ role: "developer" });
  });

  it("lets a User into the workspace but not into Logs", async () => {
    await signIn(accountId, "user", 2);
    mocks.rows = () => [accountRow({ role: "user" })];

    await expect(getWorkspaceAccount()).resolves.toEqual({ name: "Dana Reviewer", role: "user" });
    await expect(getPageUser()).resolves.toMatchObject({ role: "user" });
    await expect(requireCurrentUserRole(...LOG_VIEWER_ROLES)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(requireCurrentUserRole(...TEAM_REVIEWER_ROLES)).resolves.toMatchObject({ role: "user" });

    // A developer moved to User loses Logs on the next request.
    await signIn(accountId, "developer", 2);
    await expect(requireCurrentUserRole(...LOG_VIEWER_ROLES)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("ends the session of a disabled account", async () => {
    await signIn(accountId, "developer", 2);
    mocks.rows = () => [accountRow({ status: "disabled", session_version: 3 })];

    await expect(getSessionState()).resolves.toEqual({
      status: "ended",
      reason: "account_disabled",
      accountId,
    });
    await expect(getCurrentUser()).rejects.toBeInstanceOf(AuthenticationRequiredError);
    await expect(getWorkspaceAccount()).resolves.toBeNull();
    await expect(getPageUser()).rejects.toThrow(`redirect:${END_SESSION_PATH}`);
  });

  it("ends a session issued before a new code", async () => {
    await signIn(accountId, "developer", 1);
    mocks.rows = () => [accountRow({ session_version: 2 })];

    await expect(getSessionState()).resolves.toMatchObject({ status: "ended", reason: "version_changed" });
    await expect(getCurrentUser()).rejects.toBeInstanceOf(AuthenticationRequiredError);
  });

  it("ends the session of an account that no longer exists", async () => {
    await signIn(accountId, "developer", 1);
    mocks.rows = () => [];

    await expect(getSessionState()).resolves.toMatchObject({ status: "ended", reason: "account_missing" });
  });

  it("treats a cookie it can't verify as ended", async () => {
    mocks.token = "not-a-token";

    await expect(getSessionState()).resolves.toEqual({
      status: "ended",
      reason: "invalid_token",
      accountId: null,
    });
  });

  it("keeps the built-in accounts signed in before the migration", async () => {
    mocks.rows = () => {
      throw Object.assign(new Error('relation "accounts" does not exist'), { code: "42P01" });
    };

    await signIn("access-admin", "admin", 1);
    await expect(requireCurrentUserRole("admin")).resolves.toEqual({
      id: "access-admin",
      name: "CPE Admin",
      email: "admin@cpe.localhost",
      role: "admin",
    });

    await signIn("access-developer", "developer", 1);
    await expect(getWorkspaceAccount()).resolves.toEqual({ name: "CPE Test", role: "developer" });

    await signIn(accountId, "developer", 1);
    await expect(getCurrentUser()).rejects.toBeInstanceOf(AuthenticationRequiredError);
  });

  it("does not treat a database outage as signed out", async () => {
    const outage = new Error("fetch failed");

    mocks.rows = () => {
      throw outage;
    };
    await signIn(accountId, "developer", 2);

    await expect(getSessionState()).rejects.toBe(outage);
    await expect(getCurrentUser()).rejects.toBe(outage);
    await expect(getPageUser()).rejects.toBe(outage);
  });

  it("keeps the built-in accounts signed in while the database cannot be reached", async () => {
    mocks.rows = () => {
      throw Object.assign(new Error("Server error (HTTP status 402): Your account or project has exceeded the quota."), {
        name: "NeonDbError",
      });
    };

    // Signed in before the outage, at the account's stored version.
    await signIn("access-admin", "admin", 3);
    await expect(requireCurrentUserRole("admin")).resolves.toMatchObject({ id: "access-admin", name: "CPE Admin", role: "admin" });

    // Signed in during it, from the env alone.
    await signIn("access-developer", "developer", 1);
    await expect(getWorkspaceAccount()).resolves.toEqual({ name: "CPE Test", role: "developer" });

    // The role comes from the built-in identity, not the cookie.
    await signIn("access-developer", "admin", 1);
    await expect(requireCurrentUserRole("admin")).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("applies a disable and a new session version again once the database answers", async () => {
    mocks.rows = () => [accountRow({ id: "access-developer", name: "CPE Test", status: "disabled", session_version: 1 })];
    await signIn("access-developer", "developer", 1);
    await expect(getCurrentUser()).rejects.toBeInstanceOf(AuthenticationRequiredError);

    mocks.rows = () => [accountRow({ id: "access-admin", name: "CPE Admin", role: "admin", session_version: 4 })];
    await signIn("access-admin", "admin", 3);
    await expect(getCurrentUser()).rejects.toBeInstanceOf(AuthenticationRequiredError);
  });
});

describe("matching a session to its account", () => {
  const account = {
    id: accountId,
    name: "Dana Reviewer",
    email: null,
    role: "developer" as const,
    status: "active" as const,
    sessionVersion: 2,
  };

  it("needs the same account, active, at the same session version", () => {
    expect(sessionUserFromAccount({ sub: accountId, ver: 2 }, account)).toEqual({
      id: accountId,
      name: "Dana Reviewer",
      email: "",
      role: "developer",
    });
    expect(sessionUserFromAccount({ sub: accountId, ver: 1 }, account)).toBeNull();
    expect(sessionUserFromAccount({ sub: accountId, ver: 2 }, { ...account, status: "disabled" })).toBeNull();
    expect(sessionUserFromAccount({ sub: "access-admin", ver: 2 }, account)).toBeNull();
    expect(sessionUserFromAccount({ sub: accountId, ver: 2 }, null)).toBeNull();
  });
});
