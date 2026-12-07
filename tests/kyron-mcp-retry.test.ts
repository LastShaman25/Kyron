import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { KyronMcpError } from "@/server/kyron-mcp/errors";
import {
  callTool,
  retryingThrottledFetch,
  retryPauseMs,
  withKyronMcpClient,
} from "@/server/kyron-mcp/mcp-client";

const MCP_URL = "https://kyron.test/mcp";

describe("retrying a request Kyron refused with HTTP 429", () => {
  it("sends it again after a pause, then returns Kyron's answer", async () => {
    const { base, calls } = scriptedFetch([429, 200]);
    const pauses: number[] = [];
    const response = await retryingThrottledFetch(base, recordPauses(pauses))(MCP_URL, { method: "POST", body: "{}" });

    expect(response.status).toBe(200);
    expect(calls()).toBe(2);
    expect(base.mock.calls[1]).toEqual([MCP_URL, { method: "POST", body: "{}" }]);
    expect(pauses).toEqual([1_000]);
  });

  it("waits as long as Kyron's Retry-After asks", async () => {
    const { base } = scriptedFetch([{ status: 429, retryAfter: "3" }, 200]);
    const pauses: number[] = [];

    await retryingThrottledFetch(base, recordPauses(pauses))(MCP_URL, { method: "POST" });

    expect(pauses).toEqual([3_000]);
  });

  it("reads Retry-After as seconds or a date, at most 10 seconds", () => {
    const now = Date.parse("Mon, 07 Dec 2026 10:00:00 GMT");

    expect(retryPauseMs("2", 1_000, now)).toBe(2_000);
    expect(retryPauseMs("0.5", 1_000, now)).toBe(500);
    expect(retryPauseMs("Mon, 07 Dec 2026 10:00:05 GMT", 1_000, now)).toBe(5_000);
    expect(retryPauseMs("120", 1_000, now)).toBe(10_000);
    expect(retryPauseMs("Mon, 07 Dec 2026 11:00:00 GMT", 1_000, now)).toBe(10_000);
    // A date already past: no wait.
    expect(retryPauseMs("Mon, 07 Dec 2026 09:59:00 GMT", 1_000, now)).toBe(0);
    // Missing or unreadable: the usual pause.
    expect(retryPauseMs(null, 2_000, now)).toBe(2_000);
    expect(retryPauseMs("soon", 4_000, now)).toBe(4_000);
  });

  it("gives up after three retries and returns the 429", async () => {
    const { base, calls } = scriptedFetch([429, 429, 429, 429, 200]);
    const pauses: number[] = [];
    const response = await retryingThrottledFetch(base, recordPauses(pauses))(MCP_URL, { method: "POST" });

    expect(response.status).toBe(429);
    expect(calls()).toBe(4);
    expect(pauses).toEqual([1_000, 2_000, 4_000]);
  });

  it("does not retry any other status", async () => {
    for (const status of [500, 503, 401, 403]) {
      const { base, calls } = scriptedFetch([status, 200]);
      const pauses: number[] = [];
      const response = await retryingThrottledFetch(base, recordPauses(pauses))(MCP_URL, { method: "POST" });

      expect(response.status).toBe(status);
      expect(calls()).toBe(1);
      expect(pauses).toEqual([]);
    }
  });
});

describe("Kyron MCP tool calls Kyron refused with HTTP 429", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("succeed once Kyron takes the call again", async () => {
    const server = fakeKyronServer([{ status: 429 }, { status: 429, retryAfter: "3" }]);
    const outcome = await settle(withKyronMcpClient(MCP_URL, "token", (client) => callTool(client, "get_lesson", { id: 1 })));

    expect(outcome).toEqual({ value: expect.objectContaining({ content: [{ type: "text", text: "{\"ok\":true}" }] }) });
    expect(server.toolCalls()).toBe(3);
  });

  it("fail with the same error as before after three retries", async () => {
    const server = fakeKyronServer([{ status: 429 }, { status: 429 }, { status: 429 }, { status: 429 }]);
    const outcome = await settle(withKyronMcpClient(MCP_URL, "token", (client) => callTool(client, "get_lesson", { id: 1 })));

    expect(outcome.error).toBeInstanceOf(KyronMcpError);
    expect(outcome.error).toMatchObject({
      code: "KYRON_MCP_UNAVAILABLE",
      message: "Kyron MCP returned HTTP 429.",
      retryable: true,
    });
    expect(server.toolCalls()).toBe(4);
  });

  it("are not retried when Kyron fails with another status", async () => {
    const server = fakeKyronServer([{ status: 500 }]);
    const outcome = await settle(withKyronMcpClient(MCP_URL, "token", (client) => callTool(client, "get_lesson", { id: 1 })));

    expect(outcome.error).toMatchObject({ code: "KYRON_MCP_UNAVAILABLE", message: "Kyron MCP returned HTTP 500." });
    expect(server.toolCalls()).toBe(1);
  });
});

type Scripted = number | { status: number; retryAfter?: string };

// A fetch that answers with the given statuses in order.
function scriptedFetch(statuses: Scripted[]) {
  const queue = [...statuses];
  const base = vi.fn<(url: string | URL, init?: RequestInit) => Promise<Response>>(async () => {
    const next = queue.shift() ?? 200;
    const { status, retryAfter } = typeof next === "number" ? { status: next, retryAfter: undefined } : next;

    return new Response(status === 200 ? "{}" : "Refused", {
      status,
      headers: retryAfter ? { "Retry-After": retryAfter } : {},
    });
  });

  return { base, calls: () => base.mock.calls.length };
}

function recordPauses(pauses: number[]) {
  return async (ms: number) => {
    pauses.push(ms);
  };
}

// A Kyron MCP server behind a stubbed fetch: it answers tools/call with the
// given refusals in order, then with a result; the rest of the protocol
// (initialize, the initialized notification) always succeeds.
function fakeKyronServer(refusals: Array<{ status: number; retryAfter?: string }>) {
  const queue = [...refusals];
  let toolCalls = 0;
  const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string | URL, init?: RequestInit) => {
      // No event stream for server messages.
      if (init?.method !== "POST") {
        return new Response(null, { status: 405 });
      }

      const message = JSON.parse(String(init.body)) as { id?: number; method: string; params?: { protocolVersion?: string } };

      if (message.id === undefined) {
        return new Response(null, { status: 202 });
      }

      if (message.method === "initialize") {
        return json({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            protocolVersion: message.params?.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "kyron", version: "1.0.0" },
          },
        });
      }

      if (message.method === "tools/call") {
        toolCalls += 1;

        const refusal = queue.shift();

        if (refusal) {
          return new Response("Too many requests", {
            status: refusal.status,
            headers: refusal.retryAfter ? { "Retry-After": refusal.retryAfter } : {},
          });
        }

        return json({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "{\"ok\":true}" }] } });
      }

      return json({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Unknown method" } });
    }),
  );

  return { toolCalls: () => toolCalls };
}

// Lets the pauses between tries pass on the fake clock, then reports how the
// call ended.
async function settle<T>(promise: Promise<T>): Promise<{ value?: T; error?: unknown }> {
  const settled = promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );

  await vi.advanceTimersByTimeAsync(20_000);

  return settled;
}
