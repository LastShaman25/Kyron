import type { ApiErrorCode } from "@/types/api";

export type KyronMcpErrorCode = Extract<
  ApiErrorCode,
  | "KYRON_MCP_NOT_CONFIGURED"
  | "KYRON_MCP_NOT_CONNECTED"
  | "KYRON_MCP_TOOL_NOT_ALLOWED"
  | "KYRON_MCP_UNAVAILABLE"
  | "KYRON_INVALID_RESPONSE"
>;

export class KyronMcpError extends Error {
  readonly code: KyronMcpErrorCode;
  readonly retryable: boolean;

  constructor(code: KyronMcpErrorCode, message: string, retryable = false) {
    super(message);
    this.name = "KyronMcpError";
    this.code = code;
    this.retryable = retryable;
  }
}

export const KYRON_NOT_CONNECTED_MESSAGE = "Kyron is not connected. Use Connect Kyron first.";

// No Kyron sign-in is saved for this app's Kyron client: nobody has connected
// Kyron yet (or since the database was replaced, or after Disconnect). Other
// KYRON_MCP_NOT_CONNECTED errors are a saved sign-in that no longer works.
export class KyronNotConnectedError extends KyronMcpError {
  constructor() {
    super("KYRON_MCP_NOT_CONNECTED", KYRON_NOT_CONNECTED_MESSAGE);
    this.name = "KyronNotConnectedError";
  }
}
