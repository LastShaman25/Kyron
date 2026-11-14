import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The real session check and route handlers, with the services behind them
// faked: these tests are about who gets in, not what they get back.
const session = vi.hoisted(() => ({
  token: undefined as string | undefined,
  role: "user" as "admin" | "developer" | "user",
}));
const services = vi.hoisted(() => ({
  getLogSummary: vi.fn(async () => ({ totals: {} })),
  listDefects: vi.fn(async () => []),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/server/logging/writer", () => ({ logEvent: vi.fn(async () => undefined) }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: () => (session.token === undefined ? undefined : { value: session.token }),
  }),
}));
// Every query here is the session lookup of the signed-in account.
vi.mock("@/server/db/client", () => ({
  getDatabase: () => () =>
    Promise.resolve([
      {
        id: "6a1c3f0e-2b4d-4e8f-9a7b-1c2d3e4f5a6b",
        name: "Uma User",
        email: null,
        role: session.role,
        status: "active",
        session_version: 1,
      },
    ]),
}));
vi.mock("@/server/logging/service", () => ({
  addModelPrice: vi.fn(),
  exportLogs: vi.fn(),
  getContentVersionPage: vi.fn(),
  getLlmUsage: vi.fn(),
  getLogEvents: vi.fn(),
  getLogSummary: services.getLogSummary,
  getModelPrices: vi.fn(),
  purgeLogs: vi.fn(),
}));
vi.mock("@/server/qa/service", () => ({ getContentVersionPage: vi.fn() }));
vi.mock("@/server/qa/defects", () => ({
  createReviewerDefect: vi.fn(),
  listDefects: services.listDefects,
  parseDefectRequest: vi.fn(() => null),
}));

import { NextRequest } from "next/server";

import { GET as contentVersions } from "@/app/api/logs/content-versions/route";
import { GET as events } from "@/app/api/logs/events/route";
import { GET as logExport } from "@/app/api/logs/export/route";
import { GET as prices, POST as addPrice } from "@/app/api/logs/pricing/route";
import { POST as purge } from "@/app/api/logs/purge/route";
import { GET as summary } from "@/app/api/logs/summary/route";
import { GET as usage } from "@/app/api/logs/usage/route";
import { GET as defectExport } from "@/app/api/qa/defects/export/route";
import { GET as defects } from "@/app/api/qa/defects/route";
import { createSessionToken } from "@/server/identity/session-token";

const secret = "test-session-secret-with-at-least-32-characters";
const origin = "http://localhost:3000";
const previousSecret = process.env.SESSION_SECRET;

function get(path: string) {
  return new NextRequest(`${origin}${path}`);
}

function post(path: string, body: unknown) {
  return new NextRequest(`${origin}${path}`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// Every way into Logs.
const LOG_REQUESTS: Array<[string, () => Promise<Response>]> = [
  ["GET /api/logs/summary", () => summary()],
  ["GET /api/logs/events", () => events(get("/api/logs/events?page=1&per_page=50"))],
  ["GET /api/logs/usage", () => usage(get("/api/logs/usage?page=1&per_page=50"))],
  ["GET /api/logs/content-versions", () => contentVersions(get("/api/logs/content-versions?page=1&per_page=25"))],
  ["GET /api/logs/pricing", () => prices()],
  ["GET /api/logs/export", () => logExport(get("/api/logs/export?kind=events&format=csv"))],
  ["POST /api/logs/pricing", () => addPrice(post("/api/logs/pricing", { model: "x", inputUsdPerMillion: 1, outputUsdPerMillion: 1 }))],
  ["POST /api/logs/purge", () => purge(post("/api/logs/purge", { olderThanDays: 30 }))],
];

async function signInAs(role: "admin" | "developer" | "user") {
  session.role = role;
  session.token = await createSessionToken({ sub: "6a1c3f0e-2b4d-4e8f-9a7b-1c2d3e4f5a6b", role, ver: 1 }, secret);
}

beforeEach(() => {
  process.env.SESSION_SECRET = secret;
  session.token = undefined;
  vi.clearAllMocks();
});

afterEach(() => {
  if (previousSecret === undefined) {
    delete process.env.SESSION_SECRET;
  } else {
    process.env.SESSION_SECRET = previousSecret;
  }
});

describe("the User role", () => {
  it("is refused every Logs request", async () => {
    await signInAs("user");

    for (const [name, request] of LOG_REQUESTS) {
      const response = await request();

      expect(response.status, name).toBe(403);
    }

    expect(services.getLogSummary).not.toHaveBeenCalled();
  });

  it("opens the QA defects, like a developer", async () => {
    await signInAs("user");

    expect((await defects()).status).toBe(200);
    expect((await defectExport(get("/api/qa/defects/export?format=json"))).status).toBe(200);
    expect(services.listDefects).toHaveBeenCalledTimes(2);
  });
});

describe("developers", () => {
  it("still read Logs", async () => {
    await signInAs("developer");

    expect((await summary()).status).toBe(200);
    expect(services.getLogSummary).toHaveBeenCalledTimes(1);
  });
});
