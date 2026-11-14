import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { getAccessCodes } from "@/server/env";
import {
  createSignInAttemptLimiter,
  resolveAccessCode,
} from "@/server/identity/access-codes";
import {
  createSessionToken,
  SESSION_LIFETIME_SECONDS,
  verifySessionToken,
} from "@/server/identity/session-token";

const secret = "test-session-secret-with-at-least-32-characters";
const codes = { admin: "CPEAdmin", developer: "CPETest" };
const now = Date.parse("2026-10-30T12:00:00Z");

describe("access-code resolution", () => {
  it("maps each preset code to its role", () => {
    expect(resolveAccessCode("CPEAdmin", codes)).toBe("admin");
    expect(resolveAccessCode("CPETest", codes)).toBe("developer");
  });

  it("ignores surrounding whitespace but not case", () => {
    expect(resolveAccessCode("  CPEAdmin ", codes)).toBe("admin");
    expect(resolveAccessCode("cpeadmin", codes)).toBeNull();
    expect(resolveAccessCode("", codes)).toBeNull();
  });

  it("works without a developer code", () => {
    const adminOnly = { admin: "CPEAdmin", developer: null };

    expect(resolveAccessCode("CPEAdmin", adminOnly)).toBe("admin");
    expect(resolveAccessCode("CPETest", adminOnly)).toBeNull();
    expect(resolveAccessCode("", adminOnly)).toBeNull();
  });
});

describe("access codes from the environment", () => {
  const names = ["ACCESS_CODE_ADMIN", "ACCESS_CODE_DEVELOPER"] as const;
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));

  afterEach(() => {
    for (const name of names) {
      if (saved[name] === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = saved[name];
      }
    }
  });

  it("needs the admin code but not the developer code", () => {
    process.env.ACCESS_CODE_ADMIN = "CPEAdmin";
    delete process.env.ACCESS_CODE_DEVELOPER;
    expect(getAccessCodes()).toEqual({ admin: "CPEAdmin", developer: null });

    process.env.ACCESS_CODE_DEVELOPER = "replace_with_the_developer_access_code";
    expect(getAccessCodes()).toEqual({ admin: "CPEAdmin", developer: null });

    process.env.ACCESS_CODE_DEVELOPER = "CPETest";
    expect(getAccessCodes()).toEqual({ admin: "CPEAdmin", developer: "CPETest" });

    process.env.ACCESS_CODE_DEVELOPER = "CPEAdmin";
    expect(() => getAccessCodes()).toThrow("must be different");

    delete process.env.ACCESS_CODE_ADMIN;
    expect(() => getAccessCodes()).toThrow("ACCESS_CODE_ADMIN is not configured.");
  });
});

describe("sign-in attempt limiter", () => {
  it("locks a client out after five failures within a minute", () => {
    const limiter = createSignInAttemptLimiter();

    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect(limiter.check("client", now).allowed).toBe(true);
      limiter.recordFailure("client", now + attempt);
    }

    expect(limiter.check("client", now + 10)).toEqual({
      allowed: false,
      retryAfterSeconds: 60,
    });
    expect(limiter.check("other-client", now).allowed).toBe(true);
    expect(limiter.check("client", now + 61_000).allowed).toBe(true);
  });

  it("forgets failures older than the window and after success", () => {
    const limiter = createSignInAttemptLimiter();

    for (let attempt = 0; attempt < 4; attempt += 1) {
      limiter.recordFailure("client", now);
    }

    limiter.recordFailure("client", now + 61_000);
    expect(limiter.check("client", now + 61_001).allowed).toBe(true);

    limiter.reset("client");
    expect(limiter.check("client", now + 61_002).allowed).toBe(true);
  });
});

describe("session tokens", () => {
  it("round-trips the role, subject and session version", async () => {
    const token = await createSessionToken(
      { sub: "access-admin", role: "admin", ver: 3 },
      secret,
      now,
    );

    await expect(verifySessionToken(token, secret, now + 1000)).resolves.toEqual({
      sub: "access-admin",
      role: "admin",
      ver: 3,
      iat: now / 1000,
      exp: now / 1000 + SESSION_LIFETIME_SECONDS,
    });
  });

  it("accepts every account role, including User, and nothing else", async () => {
    const userToken = await createSessionToken({ sub: "6a1c3f0e-2b4d-4e8f-9a7b-1c2d3e4f5a6b", role: "user", ver: 2 }, secret, now);

    await expect(verifySessionToken(userToken, secret, now)).resolves.toMatchObject({ role: "user", ver: 2 });

    for (const role of ["owner", "Admin", "", null]) {
      const token = await signClaims({ sub: "x", role, ver: 1, iat: now / 1000, exp: now / 1000 + SESSION_LIFETIME_SECONDS });

      await expect(verifySessionToken(token, secret, now), String(role)).resolves.toBeNull();
    }
  });

  it("reads a cookie issued before session versions as version 1", async () => {
    const token = await signClaims({
      sub: "access-developer",
      role: "developer",
      iat: now / 1000,
      exp: now / 1000 + SESSION_LIFETIME_SECONDS,
    });

    await expect(verifySessionToken(token, secret, now)).resolves.toMatchObject({
      sub: "access-developer",
      ver: 1,
    });
  });

  it("rejects a session version that is not a whole number of at least 1", async () => {
    for (const ver of [0, -1, 1.5, "2", null]) {
      const token = await signClaims({
        sub: "access-admin",
        role: "admin",
        ver,
        iat: now / 1000,
        exp: now / 1000 + SESSION_LIFETIME_SECONDS,
      });

      await expect(verifySessionToken(token, secret, now), String(ver)).resolves.toBeNull();
    }

    await expect(
      createSessionToken({ sub: "access-admin", role: "admin", ver: 0 }, secret, now),
    ).rejects.toThrow();
  });

  it("rejects tampered, re-signed, and expired tokens", async () => {
    const token = await createSessionToken(
      { sub: "access-developer", role: "developer", ver: 1 },
      secret,
      now,
    );
    const [payload, signature] = token.split(".");
    const forgedPayload = btoa(
      JSON.stringify({ sub: "access-admin", role: "admin", iat: 0, exp: 9e9 }),
    ).replace(/=+$/, "");

    await expect(verifySessionToken(`${forgedPayload}.${signature}`, secret, now)).resolves.toBeNull();
    await expect(verifySessionToken(token, `${secret}-other`, now)).resolves.toBeNull();
    await expect(verifySessionToken(`${payload}.${signature}.extra`, secret, now)).resolves.toBeNull();
    await expect(
      verifySessionToken(token, secret, now + SESSION_LIFETIME_SECONDS * 1000),
    ).resolves.toBeNull();
  });
});

// Signs a payload the way the app does, to build tokens createSessionToken
// would not (an old cookie without "ver", or a bad version).
async function signClaims(claims: Record<string, unknown>): Promise<string> {
  const payload = base64Url(new TextEncoder().encode(JSON.stringify(claims)));
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));

  return `${payload}.${base64Url(new Uint8Array(signature))}`;
}

function base64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}
