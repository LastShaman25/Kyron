import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  calls: [] as Array<{ query: string; values: unknown[] }>,
  respond: (() => []) as (query: string, values: unknown[]) => unknown[],
}));
const logs = vi.hoisted(() => ({ logEvent: vi.fn(async () => undefined) }));

vi.mock("server-only", () => ({}));
vi.mock("@/server/logging/writer", () => logs);
vi.mock("@/server/db/client", () => ({
  getDatabase: () => (strings: TemplateStringsArray, ...values: unknown[]) => {
    const query = strings.join("?").replace(/\s+/g, " ");

    db.calls.push({ query, values });

    try {
      return Promise.resolve(db.respond(query, values));
    } catch (error) {
      return Promise.reject(error);
    }
  },
}));

import { NextRequest, type NextResponse } from "next/server";

import { POST } from "@/app/api/auth/access-code/route";
import { hashAccountCode, normalizeAccountCode } from "@/server/accounts/codes";
import { SESSION_COOKIE_NAME, verifySessionToken } from "@/server/identity/session-token";

const secret = "test-session-secret-with-at-least-32-characters";
const adminCode = "Admin-Env-Code-123";
const developerCode = "Dev-Env-Code-456";
const accountCode = "QRST-UVWX-YZ23";
const accountId = "0f6f2d4e-58b5-4c43-9d55-3f1b0c3ad1f2";
const ENV_NAMES = ["SESSION_SECRET", "ACCESS_CODE_ADMIN", "ACCESS_CODE_DEVELOPER"] as const;
const savedEnv = Object.fromEntries(ENV_NAMES.map((name) => [name, process.env[name]]));
const missingTable = Object.assign(new Error('relation "accounts" does not exist'), { code: "42P01" });

let address = 0;
let consoleOutput: unknown[][] = [];

// The attempt limiter is shared by the whole module, so each request comes
// from its own address.
function signInRequest(code: unknown, origin = "http://localhost:3000") {
  address += 1;

  return new NextRequest("http://localhost:3000/api/auth/access-code", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin,
      "x-forwarded-for": `10.0.0.${address}`,
    },
    body: JSON.stringify({ code }),
  });
}

function builtInRow(query: string, values: unknown[]) {
  const [id, name, email, role] = values;

  return query.includes("INSERT INTO accounts") ? [{ id, name, email, role, status: "active", session_version: 1 }] : [];
}

async function sessionClaims(response: NextResponse) {
  const token = response.cookies.get(SESSION_COOKIE_NAME)?.value;

  return token ? verifySessionToken(token, secret) : null;
}

beforeAll(() => {
  for (const method of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      consoleOutput.push(args);
    });
  }
});

beforeEach(() => {
  process.env.SESSION_SECRET = secret;
  process.env.ACCESS_CODE_ADMIN = adminCode;
  process.env.ACCESS_CODE_DEVELOPER = developerCode;
  db.calls = [];
  db.respond = builtInRow;
  consoleOutput = [];
});

afterEach(() => {
  // Nothing a person typed may reach a log line, a stored row or the reply.
  const recorded = JSON.stringify([logs.logEvent.mock.calls, db.calls, consoleOutput]);

  for (const code of [adminCode, developerCode, accountCode, normalizeAccountCode(accountCode)]) {
    expect(recorded).not.toContain(code);
  }
});

afterAll(() => {
  vi.restoreAllMocks();

  for (const name of ENV_NAMES) {
    if (savedEnv[name] === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = savedEnv[name];
    }
  }
});

describe("access-code sign-in", () => {
  it("signs the env admin code in as CPE Admin and records the sign-in", async () => {
    const response = await POST(signInRequest(adminCode));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ user: { name: "CPE Admin", role: "admin" } });
    await expect(sessionClaims(response)).resolves.toMatchObject({ sub: "access-admin", role: "admin", ver: 1 });
    expect(db.calls).toHaveLength(1);
    expect(db.calls[0].query).toContain("ON CONFLICT (id) DO UPDATE SET last_sign_in_at = NOW()");
    expect(logs.logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "auth.sign_in",
        actorId: "access-admin",
        actorRole: "admin",
        data: { method: "env_admin" },
      }),
    );
  });

  it("signs the env developer code in as CPE Test while it is active", async () => {
    const response = await POST(signInRequest(developerCode));

    expect(response.status).toBe(200);
    await expect(sessionClaims(response)).resolves.toMatchObject({ sub: "access-developer", role: "developer" });
  });

  it("refuses the env developer code once CPE Test is disabled", async () => {
    db.respond = () => [];

    const response = await POST(signInRequest(developerCode));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({ error: { message: "That access code is not valid." } });
    await expect(sessionClaims(response)).resolves.toBeNull();
  });

  it("refuses the developer code when ACCESS_CODE_DEVELOPER is unset", async () => {
    delete process.env.ACCESS_CODE_DEVELOPER;
    db.respond = () => [];

    const response = await POST(signInRequest(developerCode));

    expect(response.status).toBe(401);
    expect(db.calls.map((call) => call.query.trim().split(" ")[0])).toEqual(["UPDATE"]);
  });

  it("signs an account code in by its hash, ignoring case, spaces and dashes", async () => {
    db.respond = (query, values) =>
      query.includes("WHERE code_hash = ?") && values[0] === hashAccountCode(normalizeAccountCode(accountCode))
        ? [
            {
              id: accountId,
              name: "Dana Reviewer",
              email: "dana@example.com",
              role: "developer",
              status: "active",
              session_version: 4,
            },
          ]
        : [];

    const response = await POST(signInRequest(" qrst uvwx-yz23 "));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ user: { name: "Dana Reviewer", role: "developer" } });
    await expect(sessionClaims(response)).resolves.toMatchObject({ sub: accountId, role: "developer", ver: 4 });
    expect(db.calls[0].query).toContain("status = 'active'");
    expect(logs.logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: "auth.sign_in", actorId: accountId, data: { method: "account" } }),
    );
  });

  it("refuses a code that matches nothing", async () => {
    db.respond = () => [];

    const response = await POST(signInRequest(accountCode));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({ error: { message: "That access code is not valid." } });
    await expect(sessionClaims(response)).resolves.toBeNull();
    expect(logs.logEvent).toHaveBeenCalledWith(expect.objectContaining({ event: "auth.sign_in.rejected" }));
  });

  it("keeps the env codes working before the migration, and refuses account codes", async () => {
    db.respond = () => {
      throw missingTable;
    };

    const admin = await POST(signInRequest(adminCode));

    expect(admin.status).toBe(200);
    await expect(sessionClaims(admin)).resolves.toMatchObject({ sub: "access-admin", ver: 1 });

    const developer = await POST(signInRequest(developerCode));

    expect(developer.status).toBe(200);
    await expect(sessionClaims(developer)).resolves.toMatchObject({ sub: "access-developer", ver: 1 });

    const account = await POST(signInRequest(accountCode));

    expect(account.status).toBe(401);
  });

  it("signs the env codes in from the env alone while the database cannot be reached", async () => {
    // Neon over its plan quota (Dec 7, 2026).
    db.respond = () => {
      throw Object.assign(new Error("Server error (HTTP status 402): Your account or project has exceeded the quota."), {
        name: "NeonDbError",
      });
    };

    const admin = await POST(signInRequest(adminCode));

    expect(admin.status).toBe(200);
    await expect(admin.json()).resolves.toEqual({ user: { name: "CPE Admin", role: "admin" } });
    await expect(sessionClaims(admin)).resolves.toMatchObject({ sub: "access-admin", role: "admin", ver: 1 });
    expect(logs.logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "auth.sign_in",
        level: "warn",
        actorId: "access-admin",
        data: { method: "env_admin", databaseUnreachable: true },
      }),
    );

    const developer = await POST(signInRequest(developerCode));

    expect(developer.status).toBe(200);
    await expect(sessionClaims(developer)).resolves.toMatchObject({ sub: "access-developer", role: "developer" });
  });

  it("reports a database outage for an account code as an error instead of letting anyone in", async () => {
    db.respond = () => {
      throw new Error("fetch failed");
    };

    const response = await POST(signInRequest(accountCode));

    expect(response.status).toBe(500);
    await expect(sessionClaims(response)).resolves.toBeNull();
    expect(JSON.stringify(logs.logEvent.mock.calls)).not.toContain(accountCode);
  });

  it("checks the origin and the code's presence before anything else", async () => {
    expect((await POST(signInRequest(adminCode, "https://elsewhere.example"))).status).toBe(403);
    expect((await POST(signInRequest("   "))).status).toBe(400);
    expect(db.calls).toHaveLength(0);
  });
});
