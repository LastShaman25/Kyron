import { describe, expect, it } from "vitest";

import { requiresSignIn } from "@/server/identity/protected-routes";

describe("which routes need sign-in", () => {
  it("protects workspace pages and their API routes", () => {
    for (const path of [
      "/drafts",
      "/drafts/new",
      "/kyron/tools",
      "/api/drafts/x",
      "/api/source-files/complete",
      "/api/kyron-mcp/oauth/callback",
    ]) {
      expect(requiresSignIn(path), path).toBe(true);
    }
  });

  it("protects the Accounts page and its API routes", () => {
    for (const path of [
      "/accounts",
      "/api/accounts",
      "/api/accounts/x",
      "/api/accounts/access-developer/code",
    ]) {
      expect(requiresSignIn(path), path).toBe(true);
    }
  });

  it("leaves the Cron route to its own secret", () => {
    expect(requiresSignIn("/api/qa/driver")).toBe(false);
    expect(requiresSignIn("/api/qa/driver/")).toBe(false);
    expect(requiresSignIn("/api/qa/runs")).toBe(true);
  });

  it("keeps sign-in and the Kyron client file public", () => {
    for (const path of [
      "/",
      "/sign-in",
      "/api/auth/access-code",
      "/api/auth/sign-out",
      // Must stay reachable after a session ends, to clear the cookie.
      "/api/auth/end-session",
      "/oauth/kyron-client.json",
    ]) {
      expect(requiresSignIn(path), path).toBe(false);
    }
  });

  it("ignores letter case", () => {
    expect(requiresSignIn("/DRAFTS")).toBe(true);
    expect(requiresSignIn("/Api/Drafts")).toBe(true);
    expect(requiresSignIn("/API/QA/DRIVER")).toBe(false);
  });
});
