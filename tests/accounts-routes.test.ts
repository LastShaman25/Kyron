import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The real routes, service, repository and session check run against a small
// fake of the accounts table, matched by query text.
const db = vi.hoisted(() => ({
  calls: [] as Array<{ query: string; values: unknown[] }>,
  respond: (() => []) as (query: string, values: unknown[]) => unknown[],
}));
const session = vi.hoisted(() => ({ token: undefined as string | undefined }));
const logs = vi.hoisted(() => ({ logEvent: vi.fn(async () => undefined) }));

vi.mock("server-only", () => ({}));
vi.mock("@/server/logging/writer", () => logs);
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: () => (session.token === undefined ? undefined : { value: session.token }),
  }),
}));
vi.mock("@/server/db/client", () => ({
  getDatabase: () => (strings: TemplateStringsArray, ...values: unknown[]) => {
    const query = strings.join("?").replace(/\s+/g, " ").trim();

    db.calls.push({ query, values });

    try {
      return Promise.resolve(db.respond(query, values));
    } catch (error) {
      return Promise.reject(error);
    }
  },
}));

import { NextRequest, type NextResponse } from "next/server";

import { PATCH } from "@/app/api/accounts/[id]/route";
import { POST as POST_CODE } from "@/app/api/accounts/[id]/code/route";
import { GET, POST } from "@/app/api/accounts/route";
import { ACCOUNT_CODE_ALPHABET, hashAccountCode, normalizeAccountCode } from "@/server/accounts/codes";
import {
  createSessionToken,
  SESSION_COOKIE_NAME,
  verifySessionToken,
} from "@/server/identity/session-token";
import type { AccessRole, AccountCodeResponse, AccountListResponse } from "@/types/api";

type Row = {
  id: string;
  name: string;
  email: string | null;
  role: AccessRole;
  status: "active" | "disabled";
  session_version: number;
  code_hash: string | null;
  code_set_at: string | null;
  last_sign_in_at: string | null;
  created_by: string;
  record_created_at: string;
  record_updated_at: string;
};

const secret = "test-session-secret-with-at-least-32-characters";
const adminCode = "Admin-Env-Code-123";
const developerCode = "Dev-Env-Code-456";
const adaId = "6a1c3f0e-2b4d-4e8f-9a7b-1c2d3e4f5a6b";
const danaId = "0f6f2d4e-58b5-4c43-9d55-3f1b0c3ad1f2";
const danaHash = hashAccountCode("DANACODE2026");
const origin = "http://localhost:3000";
const ENV_NAMES = [
  "SESSION_SECRET",
  "ACCESS_CODE_ADMIN",
  "ACCESS_CODE_DEVELOPER",
  "VERCEL_PROJECT_PRODUCTION_URL",
  "APP_BASE_URL",
  "VERCEL",
] as const;
const savedEnv = Object.fromEntries(ENV_NAMES.map((name) => [name, process.env[name]]));
const missingTable = Object.assign(new Error('relation "accounts" does not exist'), { code: "42P01" });
const codePattern = new RegExp(`^[${ACCOUNT_CODE_ALPHABET}]{4}-[${ACCOUNT_CODE_ALPHABET}]{4}-[${ACCOUNT_CODE_ALPHABET}]{4}$`);

let table = new Map<string, Row>();
let issuedCodes: string[] = [];
let consoleOutput: unknown[][] = [];

function seed(row: Partial<Row> & Pick<Row, "id" | "name" | "role">) {
  table.set(row.id, {
    email: null,
    status: "active",
    session_version: 1,
    code_hash: null,
    code_set_at: null,
    last_sign_in_at: null,
    created_by: "system",
    record_created_at: "2026-11-14T09:00:00.000Z",
    record_updated_at: "2026-11-14T09:00:00.000Z",
    ...row,
  });
}

// What the account queries select, plus the raw hash: the app must drop it
// even if a row carried it.
function accountColumns(row: Row) {
  return { ...row, has_code: row.code_hash !== null };
}

function uniqueHash(codeHash: unknown, id: unknown) {
  if ([...table.values()].some((row) => row.code_hash === codeHash && row.id !== id)) {
    throw Object.assign(new Error("duplicate key value"), { code: "23505" });
  }
}

function accountsTable(query: string, values: unknown[]): unknown[] {
  if (query.startsWith("SELECT id, name, email, role, status, session_version FROM accounts WHERE id = ?")) {
    const row = table.get(values[0] as string);

    return row
      ? [{ id: row.id, name: row.name, email: row.email, role: row.role, status: row.status, session_version: row.session_version }]
      : [];
  }

  if (query.startsWith("SELECT") && query.includes("ORDER BY")) {
    return [...table.values()].map(accountColumns);
  }

  if (query.startsWith("SELECT") && query.endsWith("FROM accounts WHERE id = ?")) {
    const row = table.get(values[0] as string);

    return row ? [accountColumns(row)] : [];
  }

  if (query.startsWith("INSERT INTO accounts (id, name, email, role, status, code_hash")) {
    const [id, name, email, role, codeHash, createdBy] = values as [string, string, string | null, AccessRole, string, string];

    uniqueHash(codeHash, id);
    seed({ id, name, email, role, code_hash: codeHash, code_set_at: "2026-11-14T12:00:00.000Z", created_by: createdBy });

    return [accountColumns(table.get(id)!)];
  }

  if (query.startsWith("UPDATE accounts SET code_hash = ?")) {
    const [codeHash, id] = values as [string, string];
    const row = table.get(id);

    if (!row || id === "access-admin" || id === "access-developer") {
      return [];
    }

    uniqueHash(codeHash, id);
    table.set(id, { ...row, code_hash: codeHash, session_version: row.session_version + 1 });

    return [accountColumns(table.get(id)!)];
  }

  if (query.startsWith("UPDATE accounts SET name = COALESCE(")) {
    const [name, emailGiven, email, role, status, , id] = values as [
      string | null,
      boolean,
      string | null,
      AccessRole | null,
      Row["status"] | null,
      unknown,
      string,
    ];
    const row = table.get(id);

    if (!row) {
      return [];
    }

    const nextStatus = status ?? row.status;

    table.set(id, {
      ...row,
      name: name ?? row.name,
      email: emailGiven ? email : row.email,
      role: role ?? row.role,
      status: nextStatus,
      session_version: row.session_version + (nextStatus !== row.status ? 1 : 0),
    });

    return [accountColumns(table.get(id)!)];
  }

  throw new Error(`Unexpected query: ${query}`);
}

async function signInAs(sub: string, role: AccessRole, ver = table.get(sub)?.session_version ?? 1) {
  session.token = await createSessionToken({ sub, role, ver }, secret);
}

function request(path: string, method: string, body?: unknown, requestOrigin: string | null = origin) {
  return new NextRequest(`${origin}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(requestOrigin ? { origin: requestOrigin } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function params(id: string) {
  return { params: Promise.resolve({ id }) };
}

async function issued(response: NextResponse | Response): Promise<AccountCodeResponse> {
  const body = (await response.json()) as AccountCodeResponse;

  issuedCodes.push(body.code);

  return body;
}

function writesTo(prefix: string) {
  return db.calls.filter((call) => call.query.startsWith(prefix));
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
  process.env.VERCEL_PROJECT_PRODUCTION_URL = "kyron-neon.vercel.app";
  delete process.env.APP_BASE_URL;
  delete process.env.VERCEL;

  table = new Map();
  seed({ id: "access-admin", name: "CPE Admin", role: "admin", email: "admin@cpe.localhost" });
  seed({ id: "access-developer", name: "CPE Test", role: "developer", email: "developer@cpe.localhost" });
  seed({ id: adaId, name: "Ada Admin", role: "admin", code_hash: hashAccountCode("ADACODE2026"), session_version: 3 });
  seed({ id: danaId, name: "Dana Reviewer", role: "developer", email: "dana@example.com", code_hash: danaHash, session_version: 2 });

  db.calls = [];
  db.respond = accountsTable;
  session.token = undefined;
  issuedCodes = [];
  consoleOutput = [];
});

afterEach(() => {
  // A code appears only in the response that issued it: never in a log line,
  // a query value or the console.
  const recorded = JSON.stringify([logs.logEvent.mock.calls, db.calls, consoleOutput]);

  for (const code of [...issuedCodes, ...issuedCodes.map(normalizeAccountCode)]) {
    expect(recorded).not.toContain(code);
  }

  expect(JSON.stringify(logs.logEvent.mock.calls)).not.toContain("dana@example.com");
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

describe("the User role", () => {
  it("can't manage accounts", async () => {
    seed({ id: "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a", name: "Uma User", role: "user" });
    await signInAs("9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a", "user");

    expect((await GET()).status).toBe(403);
    expect((await POST(request("/api/accounts", "POST", { name: "Sam", role: "user" }))).status).toBe(403);
    expect(writesTo("INSERT")).toHaveLength(0);
  });

  it("is a role the admin can give, and the only other choices are Admin and Developer", async () => {
    await signInAs(adaId, "admin");

    const created = await issued(await POST(request("/api/accounts", "POST", { name: "Uma User", role: "user" })));

    expect(created.account).toMatchObject({ name: "Uma User", role: "user", status: "active" });

    const moved = await PATCH(request(`/api/accounts/${danaId}`, "PATCH", { role: "user" }), params(danaId));

    expect(moved.status).toBe(200);
    expect(table.get(danaId)?.role).toBe("user");

    const wrong = await POST(request("/api/accounts", "POST", { name: "Sam", role: "owner" }));

    expect(wrong.status).toBe(400);
    await expect(wrong.json()).resolves.toMatchObject({ error: { message: "Choose Admin, Developer or User." } });
  });

  it("asks for the migration when the table doesn't allow it yet", async () => {
    await signInAs(adaId, "admin");
    db.respond = (query, values) => {
      if (query.startsWith("INSERT INTO accounts")) {
        throw Object.assign(new Error('violates check constraint "accounts_role_check"'), {
          code: "23514",
          constraint: "accounts_role_check",
        });
      }

      return accountsTable(query, values);
    };

    const response = await POST(request("/api/accounts", "POST", { name: "Uma User", role: "user" }));

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: { message: "The User role needs the latest migration. Run npm run db:migrate first." },
    });
  });
});

describe("who may use the accounts routes", () => {
  it("answers 401 when signed out", async () => {
    const list = await GET();

    expect(list.status).toBe(401);
    expect(list.headers.get("cache-control")).toBe("no-store");
    expect((await POST(request("/api/accounts", "POST", { name: "Sam", role: "developer" }))).status).toBe(401);
    expect(writesTo("INSERT")).toHaveLength(0);
  });

  it("refuses developers", async () => {
    await signInAs(danaId, "developer");

    expect((await GET()).status).toBe(403);
    expect((await POST(request("/api/accounts", "POST", { name: "Sam", role: "developer" }))).status).toBe(403);
    expect((await PATCH(request(`/api/accounts/${danaId}`, "PATCH", { name: "Me" }), params(danaId))).status).toBe(403);
    expect((await POST_CODE(request(`/api/accounts/${danaId}/code`, "POST", {}), params(danaId))).status).toBe(403);
    expect(db.calls.every((call) => call.query.startsWith("SELECT id, name, email, role, status, session_version FROM"))).toBe(true);
  });

  it("refuses an account whose session has ended", async () => {
    await signInAs(adaId, "admin", 2);

    expect((await GET()).status).toBe(401);
  });

  it("refuses writes from another origin before anything else", async () => {
    await signInAs("access-admin", "admin");

    const elsewhere = "https://elsewhere.example";

    expect((await POST(request("/api/accounts", "POST", { name: "Sam", role: "developer" }, elsewhere))).status).toBe(403);
    expect((await PATCH(request(`/api/accounts/${danaId}`, "PATCH", { name: "X" }, elsewhere), params(danaId))).status).toBe(403);
    expect((await POST_CODE(request(`/api/accounts/${danaId}/code`, "POST", {}, null), params(danaId))).status).toBe(403);
    expect(db.calls).toHaveLength(0);
  });
});

describe("the account list", () => {
  it("lists accounts without codes or hashes", async () => {
    await signInAs("access-admin", "admin");

    const response = await GET();
    const text = await response.text();
    const body = JSON.parse(text) as AccountListResponse;

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body.invitationSiteUrl).toBe("https://kyron-neon.vercel.app");
    expect(body.accounts.map((account) => account.id)).toEqual(["access-admin", "access-developer", adaId, danaId]);
    expect(body.accounts[0]).toMatchObject({ isSelf: true, builtIn: true, signInMethod: "env_admin" });
    expect(text).not.toMatch(/code_?hash|has_?code/i);
    expect(text).not.toContain(danaHash);

    const listQuery = db.calls.find((call) => call.query.includes("ORDER BY"))?.query ?? "";

    expect(listQuery.replace("code_hash IS NOT NULL AS has_code", "")).not.toContain("code_hash");
  });

  it("asks for the migration when the table is missing", async () => {
    await signInAs("access-admin", "admin");
    db.respond = () => {
      throw missingTable;
    };

    const response = await GET();

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: { message: "Accounts aren't set up yet. Run npm run db:migrate first." },
    });
  });
});

describe("creating an account", () => {
  it("returns the new code once, with no-store, and stores only its hash", async () => {
    await signInAs("access-admin", "admin");

    const response = await POST(
      request("/api/accounts", "POST", { name: " Sam Writer ", email: "Sam@Example.com ", role: "developer" }),
    );
    const body = await issued(response);

    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body.code).toMatch(codePattern);
    expect(body.signInUrl).toBe("https://kyron-neon.vercel.app/sign-in");
    expect(body.account).toMatchObject({ name: "Sam Writer", email: "sam@example.com", role: "developer", isSelf: false });
    expect(writesTo("INSERT")[0].values).toContain(hashAccountCode(normalizeAccountCode(body.code)));
    expect(logs.logEvent).toHaveBeenCalledWith(expect.objectContaining({ event: "auth.account.created" }));

    // It is never shown again.
    const list = await (await GET()).text();

    expect(list).toContain("Sam Writer");
    expect(list).not.toContain(body.code);
  });

  it("checks the fields and the typed code", async () => {
    await signInAs("access-admin", "admin");

    expect((await POST(request("/api/accounts", "POST", { role: "developer" }))).status).toBe(400);
    expect((await POST(request("/api/accounts", "POST", { name: "Sam", role: "owner" }))).status).toBe(400);
    expect((await POST(request("/api/accounts", "POST", { name: "Sam", email: "not-an-email", role: "developer" }))).status).toBe(400);
    expect((await POST(request("/api/accounts", "POST", { name: "Line\nbreak", role: "developer" }))).status).toBe(400);

    const reserved = await POST(request("/api/accounts", "POST", { name: "Sam", role: "developer", code: adminCode.toLowerCase() }));

    expect(reserved.status).toBe(400);
    expect(writesTo("INSERT")).toHaveLength(0);
  });

  it("says when a typed code is taken", async () => {
    await signInAs("access-admin", "admin");

    const response = await POST(request("/api/accounts", "POST", { name: "Sam", role: "developer", code: "dana-code-2026" }));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: { message: "That code is already in use; choose another." },
    });
  });
});

describe("changing an account", () => {
  it("disables another account, which ends its session", async () => {
    await signInAs("access-admin", "admin");

    const response = await PATCH(request(`/api/accounts/${danaId}`, "PATCH", { status: "disabled" }), params(danaId));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toMatchObject({ account: { id: danaId, status: "disabled" } });
    expect(table.get(danaId)?.session_version).toBe(3);

    // Dana's cookie, issued at version 2, no longer works.
    await signInAs(danaId, "developer", 2);
    expect((await GET()).status).toBe(401);
  });

  it("refuses to disable yourself or demote CPE Admin", async () => {
    await signInAs(adaId, "admin");

    expect((await PATCH(request(`/api/accounts/${adaId}`, "PATCH", { status: "disabled" }), params(adaId))).status).toBe(409);
    expect(
      (await PATCH(request("/api/accounts/access-admin", "PATCH", { role: "developer" }), params("access-admin"))).status,
    ).toBe(409);
    expect(writesTo("UPDATE")).toHaveLength(0);
  });

  it("answers 404 for an id that can't be an account, without a lookup", async () => {
    await signInAs("access-admin", "admin");

    const response = await PATCH(request("/api/accounts/not-an-id", "PATCH", { name: "X" }), params("not-an-id"));

    expect(response.status).toBe(404);
    expect(db.calls.filter((call) => call.query.includes("has_code"))).toHaveLength(0);
  });

  it("refuses an empty change", async () => {
    await signInAs("access-admin", "admin");

    expect((await PATCH(request(`/api/accounts/${danaId}`, "PATCH", {}), params(danaId))).status).toBe(400);
  });
});

describe("issuing a new code", () => {
  it("returns the code once and leaves the caller's cookie alone", async () => {
    await signInAs("access-admin", "admin");

    const response = await POST_CODE(request(`/api/accounts/${danaId}/code`, "POST", {}), params(danaId));
    const body = await issued(response);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body.code).toMatch(codePattern);
    expect(table.get(danaId)).toMatchObject({
      code_hash: hashAccountCode(normalizeAccountCode(body.code)),
      session_version: 3,
    });
    expect(response.cookies.get(SESSION_COOKIE_NAME)).toBeUndefined();
  });

  it("re-issues your own cookie with the new version when you give yourself a code", async () => {
    await signInAs(adaId, "admin");

    const response = await POST_CODE(request(`/api/accounts/${adaId}/code`, "POST"), params(adaId));

    await issued(response);
    expect(response.status).toBe(200);

    const token = response.cookies.get(SESSION_COOKIE_NAME)?.value;

    await expect(token ? verifySessionToken(token, secret) : null).resolves.toMatchObject({
      sub: adaId,
      role: "admin",
      ver: 4,
    });

    // The new cookie works; the old one doesn't.
    session.token = token;
    expect((await GET()).status).toBe(200);
    await signInAs(adaId, "admin", 3);
    expect((await GET()).status).toBe(401);
  });

  it("refuses the built-ins", async () => {
    await signInAs("access-admin", "admin");

    const response = await POST_CODE(request("/api/accounts/access-developer/code", "POST", {}), params("access-developer"));

    expect(response.status).toBe(409);
    expect(writesTo("UPDATE")).toHaveLength(0);
  });
});
