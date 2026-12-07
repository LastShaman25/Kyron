import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  order: [] as string[],
  restart: vi.fn<(options: unknown) => Promise<{ started: number; left: number }>>(async () => ({ started: 1, left: 3 })),
  logEvent: vi.fn(async () => undefined),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/server/drafts/kyron-drafts/service", () => ({
  syncGeneratingDraftsForAllOwners: async () => {
    mocks.order.push("drafts");
    return 0;
  },
}));
vi.mock("@/server/production/service", () => ({
  advanceProductionJobs: async () => {
    mocks.order.push("jobs");
    return 0;
  },
}));
vi.mock("@/server/qa/pipeline", () => ({
  driveQaRunsUntil: async () => {
    mocks.order.push("runs");
    return 2;
  },
}));
vi.mock("@/server/qa/service", () => ({
  restartChecksStoppedForKyronSignIn: async (options: unknown) => {
    mocks.order.push("restart");
    return mocks.restart(options);
  },
}));
vi.mock("@/server/logging/writer", () => ({ logEvent: mocks.logEvent }));

import { NextRequest } from "next/server";

import { POST } from "@/app/api/qa/driver/route";

const savedSecret = process.env.CRON_SECRET;
const tick = () =>
  POST(new NextRequest("http://localhost:3000/api/qa/driver", { method: "POST", headers: { authorization: "Bearer tick-secret" } }));

beforeEach(() => {
  process.env.CRON_SECRET = "tick-secret";
  mocks.order = [];
});

afterEach(() => {
  process.env.CRON_SECRET = savedSecret;
});

describe("the QA worker tick", () => {
  it("starts one check stopped for the Kyron sign-in again, before driving the runs", async () => {
    const response = await tick();

    await expect(response.json()).resolves.toMatchObject({ runs: 2, restarted: 1 });
    expect(mocks.order).toEqual(["drafts", "jobs", "restart", "runs"]);
    expect(mocks.restart).toHaveBeenCalledWith({ deadline: expect.any(Number), limit: 1 });
  });

  it("logs a failed look for stopped checks and still drives the runs", async () => {
    mocks.restart.mockRejectedValueOnce(new Error("database unreachable"));

    const response = await tick();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ runs: 2, restarted: 0 });
    expect(mocks.order).toContain("runs");
    expect(mocks.logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: "qa.restart_failed", level: "warn", message: expect.stringContaining("database unreachable") }),
    );
  });
});
