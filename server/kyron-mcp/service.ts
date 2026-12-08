import "server-only";

import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

import { getKyronMcpEnv, getTokenEncryptionKey, selfHostedKyronClientId } from "@/server/env";
import { logEvent } from "@/server/logging/writer";
import type { CurrentUser } from "@/server/identity/current-user";
import type {
  KyronClientMetadataSetup,
  KyronMcpCapabilityManifest,
  KyronMcpConnectionStatus,
  KyronMcpToolCallResponse,
} from "@/types/api";

import { decryptJson, encryptJson } from "./encryption";
import { KyronMcpError, KyronNotConnectedError } from "./errors";
import {
  callTool,
  describeServer,
  isExplorerAllowedTool,
  KyronMcpUnauthorizedError,
  listAllTools,
  readToolResultData,
  summarizeTool,
  summarizeToolResult,
  withKyronMcpClient,
} from "./mcp-client";
import {
  buildAuthorizationUrl,
  buildClientMetadataDocument,
  createPendingAuthorization,
  discoverKyronAuthorizationServer,
  exchangeAuthorizationCode,
  PENDING_AUTHORIZATION_MAX_AGE_MS,
  refreshAccessToken,
  revokeToken,
  tokenNeedsRefresh,
} from "./oauth";
import { containsGenerateFlag, isScenePictureRedraw, QA_RENDER_TOOL, QA_WRITE_TOOLS } from "./qa-tools";
import {
  deleteKyronConnection,
  readKyronConnection,
  saveKyronConnection,
} from "./token-store";
import type {
  KyronAuthorizationServer,
  KyronToolReader,
  KyronToolSession,
  PendingKyronAuthorization,
  StoredKyronConnection,
} from "./types";

export const PENDING_AUTHORIZATION_COOKIE = "kyron_oauth_pending";
export const PENDING_AUTHORIZATION_COOKIE_PATH = "/api/kyron-mcp/oauth";

const AUTHORIZATION_SERVER_CACHE_MS = 60 * 60 * 1000;

// What a read is for, so the log tells QA's reads apart from a person
// looking: the admin content view, or the course's content and scenes (and
// their pictures) opened on "Check content & scenes".
// review.video: a person playing the rendered videos of an approved course.
export type ReadPurpose = "qa.read" | "admin.view" | "review.view" | "review.video";

export function getKyronClientMetadataSetup(): KyronClientMetadataSetup {
  const env = getKyronMcpEnv();
  const clientId = env.KYRON_OAUTH_CLIENT_ID;

  return {
    clientId,
    selfHosted: env.KYRON_OAUTH_CLIENT_SELF_HOSTED,
    redirectUri: env.KYRON_OAUTH_REDIRECT_URI,
    documentJson: JSON.stringify(
      buildClientMetadataDocument(
        clientId ?? "https://YOUR-HOSTED-FILE-URL",
        env.KYRON_OAUTH_REDIRECT_URI,
        { selfHosted: env.KYRON_OAUTH_CLIENT_SELF_HOSTED },
      ),
      null,
      2,
    ),
  };
}

// The client file this app serves at /oauth/kyron-client.json. Its client_id
// is the file's own address, as Kyron requires.
export function getSelfHostedClientDocument() {
  return buildClientMetadataDocument(selfHostedKyronClientId(), getKyronMcpEnv().KYRON_OAUTH_REDIRECT_URI, {
    selfHosted: true,
  });
}

export async function getKyronMcpConnectionStatus(): Promise<KyronMcpConnectionStatus> {
  const env = getKyronMcpEnv();
  const clientId = env.KYRON_OAUTH_CLIENT_ID;
  const redirectUri = env.KYRON_OAUTH_REDIRECT_URI;

  if (!clientId) {
    return { status: "not_configured", redirectUri };
  }

  const connection = await readKyronConnection();

  if (!connection || connection.clientId !== clientId) {
    return { status: "disconnected", clientId, redirectUri };
  }

  return {
    status: "connected",
    clientId,
    redirectUri,
    scope: connection.scope,
    connectedAt: connection.connectedAt,
    connectedBy: connection.connectedBy,
    accessTokenExpiresAt: connection.expiresAt,
    canRefresh: connection.refreshToken !== null,
  };
}

export async function beginKyronAuthorization(): Promise<{
  authorizationUrl: string;
  pendingCookieValue: string;
}> {
  const env = getKyronMcpEnv();
  const pending = createPendingAuthorization(
    requireClientId(),
    env.KYRON_OAUTH_REDIRECT_URI,
  );
  const server = await getAuthorizationServer();

  return {
    authorizationUrl: buildAuthorizationUrl(server, pending).toString(),
    pendingCookieValue: encryptJson(pending, getTokenEncryptionKey()),
  };
}

export async function completeKyronAuthorization({
  code,
  pendingCookieValue,
  state,
  user,
}: {
  code: string;
  pendingCookieValue: string | undefined;
  state: string;
  user: CurrentUser;
}): Promise<void> {
  const pending = readPendingAuthorization(pendingCookieValue);
  const env = getKyronMcpEnv();

  if (
    !pending ||
    pending.state !== state ||
    Date.now() - pending.createdAt > PENDING_AUTHORIZATION_MAX_AGE_MS ||
    pending.clientId !== requireClientId() ||
    pending.redirectUri !== env.KYRON_OAUTH_REDIRECT_URI
  ) {
    throw new KyronMcpError(
      "KYRON_MCP_NOT_CONNECTED",
      "The Kyron sign-in expired or did not match this browser. Try connecting again.",
    );
  }

  const tokens = await exchangeAuthorizationCode(
    await getAuthorizationServer(),
    pending,
    code,
  );

  await saveKyronConnection({
    ...tokens,
    clientId: pending.clientId,
    connectedAt: new Date().toISOString(),
    connectedBy: user.name,
  });
  await logEvent({
    category: "kyron_mcp",
    event: "kyron_mcp.connected",
    message: `${user.name} connected Kyron MCP (scope ${tokens.scope}).`,
    actorId: user.id,
    actorRole: user.role,
  });
}

export async function disconnectKyron(): Promise<void> {
  const connection = await readKyronConnection();

  if (connection) {
    try {
      await revokeToken(
        await getAuthorizationServer(),
        connection.clientId,
        connection.refreshToken ?? connection.accessToken,
      );
    } catch {
      // Local tokens are removed even if Kyron cannot be reached to revoke them.
    }
  }

  await deleteKyronConnection();
  await logEvent({
    category: "kyron_mcp",
    event: "kyron_mcp.disconnected",
    message: "Kyron MCP was disconnected and its local tokens deleted.",
  });
}

export async function getKyronCapabilityManifest(): Promise<KyronMcpCapabilityManifest> {
  const allowlist = getKyronMcpEnv().KYRON_MCP_READ_TOOLS;

  return withConnectedClient(async (client) => {
    const tools = await listAllTools(client);

    return {
      fetchedAt: new Date().toISOString(),
      ...describeServer(client),
      tools: tools.map((tool) => summarizeTool(tool, allowlist)),
    };
  });
}

export async function callKyronReadOnlyTool(
  name: string,
  args: Record<string, unknown>,
): Promise<KyronMcpToolCallResponse> {
  const allowlist = getKyronMcpEnv().KYRON_MCP_READ_TOOLS;

  return withConnectedClient(async (client) => {
    const tool = (await listAllTools(client)).find(
      (candidate) => candidate.name === name,
    );

    if (!tool) {
      throw new KyronMcpError(
        "KYRON_MCP_TOOL_NOT_ALLOWED",
        `Kyron does not offer a tool named "${name}".`,
      );
    }

    if (!isExplorerAllowedTool(tool, allowlist)) {
      throw new KyronMcpError(
        "KYRON_MCP_TOOL_NOT_ALLOWED",
        `"${name}" is not marked read-only, so the explorer will not run it.`,
      );
    }

    const startedAt = Date.now();
    const result = await callTool(client, name, args);
    const summary = summarizeToolResult(result);

    await logEvent({
      category: "kyron_mcp",
      event: "kyron_mcp.tool_call",
      level: summary.isError ? "warn" : "info",
      message: `Ran read-only tool ${name}${summary.isError ? " (tool reported an error)" : ""}.`,
      durationMs: Date.now() - startedAt,
      data: { tool: name, contentItems: summary.content.length, truncated: summary.truncated },
    });

    return {
      result: summary,
      durationMs: Date.now() - startedAt,
    };
  });
}

// Runs several read-only tool calls in one Kyron session, for reading a whole
// lesson. Tools Kyron does not mark read-only are refused. The purpose labels
// the log entries, so admin views are told apart from QA reads.
export async function withKyronReader<T>(
  run: (read: KyronToolReader) => Promise<T>,
  purpose: ReadPurpose = "qa.read",
): Promise<T> {
  return withKyronSession(false, purpose, ({ read }) => run(read));
}

// Read-only tools plus the few update tools QA fixes use. Deleting,
// publishing, generating and settings changes are never allowed, and update
// arguments never carry "generate_*" (render) flags: rendering happens only
// through the approved render (QA_RENDER_TOOL), as the last step.
export async function withKyronWriter<T>(run: (session: KyronToolSession) => Promise<T>): Promise<T> {
  return withKyronSession(true, "qa.read", run);
}

// What the saved Kyron sign-in lets QA do: write, only read, or nothing,
// when no sign-in is saved for this app's Kyron client. Only the saved record
// is looked at; Kyron is not called, so a saved sign-in Kyron no longer
// accepts still counts. A failed database read throws (a step tries again)
// rather than passing for "not connected".
export type KyronAccess = "write" | "read_only" | "not_connected";

// The saved sign-in: what it allows, and when and by whom Connect Kyron made
// it (a token refresh keeps both). Null when Kyron is not connected.
export type SavedKyronSignIn = {
  access: Exclude<KyronAccess, "not_connected">;
  connectedAt: string;
  connectedBy: string;
};

export async function savedKyronSignIn(): Promise<SavedKyronSignIn | null> {
  const clientId = getKyronMcpEnv().KYRON_OAUTH_CLIENT_ID;
  const connection = await readKyronConnection();

  if (!connection || !clientId || connection.clientId !== clientId) {
    return null;
  }

  return {
    access: connection.scope.split(/\s+/).includes("write") ? "write" : "read_only",
    connectedAt: connection.connectedAt,
    connectedBy: connection.connectedBy,
  };
}

export async function kyronAccess(): Promise<KyronAccess> {
  return (await savedKyronSignIn())?.access ?? "not_connected";
}

async function withKyronSession<T>(
  allowWrites: boolean,
  readPurpose: ReadPurpose,
  run: (session: KyronToolSession) => Promise<T>,
): Promise<T> {
  const allowlist = getKyronMcpEnv().KYRON_MCP_READ_TOOLS;

  return withConnectedClient(async (client) => {
    const readable = new Set(
      (await listAllTools(client))
        .filter((tool) => isExplorerAllowedTool(tool, allowlist))
        .map((tool) => tool.name),
    );
    const call =
      (purpose: ReadPurpose | "qa.write", allowed: (name: string) => boolean) =>
      async (name: string, args: Record<string, unknown>, detail: Record<string, unknown> = {}) => {
        if (!allowed(name)) {
          throw new KyronMcpError(
            "KYRON_MCP_TOOL_NOT_ALLOWED",
            `QA does not call the Kyron tool "${name}" (${purpose === "qa.write" ? "not an allowed update" : "not read-only"}).`,
          );
        }

        // Videos render only through the approved render. The one exception
        // redraws a single scene's picture (QA's picture check).
        if (purpose === "qa.write" && containsGenerateFlag(args) && !isScenePictureRedraw(name, args)) {
          throw new KyronMcpError(
            "KYRON_MCP_TOOL_NOT_ALLOWED",
            `"${name}" was called with a render flag; videos render only through the approved render.`,
          );
        }

        const startedAt = Date.now();
        const result = await callTool(client, name, args);

        await logEvent({
          category: "kyron_mcp",
          event: "kyron_mcp.tool_call",
          level: result.isError ? "warn" : "info",
          message: `${toolCallVerb(purpose)} ${name}${result.isError ? " (tool reported an error)" : ""}.`,
          durationMs: Date.now() - startedAt,
          data: { tool: name, purpose, ...detail },
        });

        return readToolResultData(name, result);
      };

    return run({
      read: call(readPurpose, (name) => readable.has(name)),
      write: call("qa.write", (name) => allowWrites && (QA_WRITE_TOOLS.has(name) || name === QA_RENDER_TOOL)),
    });
  });
}

function toolCallVerb(purpose: ReadPurpose | "qa.write"): string {
  switch (purpose) {
    case "qa.read":
      return "QA read";
    case "qa.write":
      return "QA updated";
    case "admin.view":
      return "Admin view read";
    case "review.view":
      return "Course review read";
    case "review.video":
      return "Course video read";
  }
}

async function withConnectedClient<T>(
  run: (client: Client) => Promise<T>,
): Promise<T> {
  const mcpUrl = getKyronMcpEnv().KYRON_MCP_URL;
  let connection = await getUsableConnection(false);

  try {
    return await withKyronMcpClient(mcpUrl, connection.accessToken, run);
  } catch (error) {
    if (!(error instanceof KyronMcpUnauthorizedError) || !connection.refreshToken) {
      throw error;
    }

    // The access token may have been revoked early; refresh once and retry.
    connection = await getUsableConnection(true);

    return withKyronMcpClient(mcpUrl, connection.accessToken, run);
  }
}

async function getUsableConnection(
  forceRefresh: boolean,
): Promise<StoredKyronConnection> {
  const connection = await readKyronConnection();

  if (!connection || connection.clientId !== requireClientId()) {
    throw new KyronNotConnectedError();
  }

  if (!forceRefresh && !tokenNeedsRefresh(connection)) {
    return connection;
  }

  if (!connection.refreshToken) {
    throw new KyronMcpError(
      "KYRON_MCP_NOT_CONNECTED",
      "The Kyron sign-in expired. Connect Kyron again.",
    );
  }

  return refreshConnection(connection);
}

let refreshInFlight: Promise<StoredKyronConnection> | null = null;

function refreshConnection(
  connection: StoredKyronConnection,
): Promise<StoredKyronConnection> {
  // Concurrent requests share one refresh so a rotated token is not reused.
  refreshInFlight ??= (async () => {
    try {
      const tokens = await refreshAccessToken(
        await getAuthorizationServer(),
        connection.clientId,
        connection.refreshToken ?? "",
      );
      const refreshed = { ...connection, ...tokens };

      await saveKyronConnection(refreshed);

      return refreshed;
    } catch (error) {
      // On Vercel another instance may have refreshed (and rotated) the token
      // first; use the one it saved.
      const stored = await readKyronConnection().catch(() => null);

      if (stored && stored.accessToken !== connection.accessToken && !tokenNeedsRefresh(stored)) {
        return stored;
      }

      throw error;
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

let cachedAuthorizationServer:
  | { value: KyronAuthorizationServer; expiresAt: number }
  | undefined;

async function getAuthorizationServer(): Promise<KyronAuthorizationServer> {
  if (cachedAuthorizationServer && cachedAuthorizationServer.expiresAt > Date.now()) {
    return cachedAuthorizationServer.value;
  }

  const value = await discoverKyronAuthorizationServer(
    getKyronMcpEnv().KYRON_MCP_URL,
  );

  cachedAuthorizationServer = {
    value,
    expiresAt: Date.now() + AUTHORIZATION_SERVER_CACHE_MS,
  };

  return value;
}

function requireClientId(): string {
  const clientId = getKyronMcpEnv().KYRON_OAUTH_CLIENT_ID;

  if (!clientId) {
    throw new KyronMcpError(
      "KYRON_MCP_NOT_CONFIGURED",
      "KYRON_OAUTH_CLIENT_ID is not set. Host the client metadata file and add its URL to .env.local.",
    );
  }

  return clientId;
}

function readPendingAuthorization(
  cookieValue: string | undefined,
): PendingKyronAuthorization | null {
  if (!cookieValue) {
    return null;
  }

  const value = decryptJson(cookieValue, getTokenEncryptionKey());

  if (typeof value !== "object" || value === null) {
    return null;
  }

  const record = value as Record<string, unknown>;

  if (
    typeof record.state !== "string" ||
    typeof record.codeVerifier !== "string" ||
    typeof record.clientId !== "string" ||
    typeof record.redirectUri !== "string" ||
    typeof record.createdAt !== "number"
  ) {
    return null;
  }

  return {
    state: record.state,
    codeVerifier: record.codeVerifier,
    clientId: record.clientId,
    redirectUri: record.redirectUri,
    createdAt: record.createdAt,
  };
}
