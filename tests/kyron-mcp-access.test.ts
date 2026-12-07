import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readKyronConnection: vi.fn(),
  connect: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/server/logging/writer", () => ({ logEvent: vi.fn() }));
vi.mock("@/server/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/env")>()),
  getKyronMcpEnv: () => ({
    KYRON_MCP_URL: "http://127.0.0.1:9/mcp",
    KYRON_OAUTH_CLIENT_ID: "https://site.example/oauth/kyron-client.json",
    KYRON_OAUTH_CLIENT_SELF_HOSTED: true,
    KYRON_OAUTH_REDIRECT_URI: "https://site.example/api/kyron-mcp/oauth/callback",
    KYRON_TOKEN_FILE: "unused.json",
    KYRON_MCP_READ_TOOLS: [],
  }),
}));
vi.mock("@/server/kyron-mcp/token-store", () => ({
  readKyronConnection: mocks.readKyronConnection,
  saveKyronConnection: vi.fn(),
  deleteKyronConnection: vi.fn(),
}));
// Nothing here may reach Kyron.
vi.mock("@/server/kyron-mcp/mcp-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/kyron-mcp/mcp-client")>()),
  withKyronMcpClient: mocks.connect,
}));

import { KyronNotConnectedError } from "@/server/kyron-mcp/errors";
import { kyronAccess, savedKyronSignIn, withKyronReader } from "@/server/kyron-mcp/service";

function connection(overrides: Record<string, unknown> = {}) {
  return {
    accessToken: "access",
    refreshToken: "refresh",
    tokenType: "Bearer",
    scope: "read write",
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    clientId: "https://site.example/oauth/kyron-client.json",
    connectedAt: "2026-12-07T15:00:00.000Z",
    connectedBy: "CPE Admin",
    ...overrides,
  };
}

beforeEach(() => {
  mocks.readKyronConnection.mockReset();
  mocks.connect.mockReset();
});

describe("the saved Kyron sign-in, as QA sees it", () => {
  it("is not connected when nothing is saved, or the sign-in is another client's", async () => {
    mocks.readKyronConnection.mockResolvedValue(null);
    expect(await savedKyronSignIn()).toBeNull();
    expect(await kyronAccess()).toBe("not_connected");

    mocks.readKyronConnection.mockResolvedValue(connection({ clientId: "https://gist.example/kyron-client.json" }));
    expect(await savedKyronSignIn()).toBeNull();
    expect(await kyronAccess()).toBe("not_connected");
  });

  it("tells writing from reading only, and keeps when and by whom Kyron was connected", async () => {
    mocks.readKyronConnection.mockResolvedValue(connection());
    expect(await savedKyronSignIn()).toEqual({ access: "write", connectedAt: "2026-12-07T15:00:00.000Z", connectedBy: "CPE Admin" });

    mocks.readKyronConnection.mockResolvedValue(connection({ scope: "read" }));
    expect(await kyronAccess()).toBe("read_only");
  });

  it("passes a failed database read on instead of calling it not connected", async () => {
    mocks.readKyronConnection.mockRejectedValue(new Error("connection terminated unexpectedly"));

    await expect(kyronAccess()).rejects.toThrow("connection terminated unexpectedly");
    await expect(savedKyronSignIn()).rejects.toThrow("connection terminated unexpectedly");
  });

  it("refuses a Kyron read with no saved sign-in as 'not connected', before calling Kyron", async () => {
    mocks.readKyronConnection.mockResolvedValue(null);

    await expect(withKyronReader(async () => "read")).rejects.toBeInstanceOf(KyronNotConnectedError);
    expect(mocks.connect).not.toHaveBeenCalled();
  });
});
