import { parseJsonResponse } from "@/features/drafts/shared/api-response";
import type {
  AccountCodeResponse,
  AccountListResponse,
  AccountResponse,
  CreateAccountRequest,
  NewAccountCodeRequest,
  UpdateAccountRequest,
} from "@/types/api";

// Codes travel only in request and response bodies, never in a URL.

export function listAccounts(signal?: AbortSignal) {
  return getJson<AccountListResponse>("/api/accounts", signal);
}

export function createAccount(request: CreateAccountRequest) {
  return sendJson<AccountCodeResponse>("POST", "/api/accounts", request);
}

export function updateAccount(id: string, request: UpdateAccountRequest) {
  return sendJson<AccountResponse>("PATCH", `/api/accounts/${encodeURIComponent(id)}`, request);
}

export function issueNewAccountCode(id: string, request: NewAccountCodeRequest = {}) {
  return sendJson<AccountCodeResponse>("POST", `/api/accounts/${encodeURIComponent(id)}/code`, request);
}

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    cache: "no-store",
    credentials: "same-origin",
    signal,
  });

  return parseJsonResponse<T>(response);
}

async function sendJson<T>(method: "POST" | "PATCH", url: string, body: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
    credentials: "same-origin",
  });

  return parseJsonResponse<T>(response);
}
