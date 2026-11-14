import "server-only";

import { NextResponse } from "next/server";

import {
  conflictErrorResponse,
  identityErrorResponse,
  internalErrorResponse,
  noStoreHeaders,
  notFoundErrorResponse,
  requestErrorResponse,
} from "@/server/http/api-response";
import type { AccessRole, AccountStatus, ApiErrorResponse } from "@/types/api";

import {
  AccountCodeError,
  AccountNotFoundError,
  AccountRuleError,
  AccountsNotReadyError,
  type NewAccountInput,
  type NewCodeInput,
} from "./service";
import { isBuiltInAccountId, type AccountPatch } from "./types";

export type AccountRouteContext = {
  params: Promise<{ id: string }>;
};

export type ParseResult<T> = { ok: true; value: T } | { ok: false; message: string };

const MAX_NAME_LENGTH = 80;
const MAX_EMAIL_LENGTH = 254;
// Generous: the service applies the real code rules and explains them.
const MAX_CODE_INPUT_LENGTH = 200;
const ROLES: readonly AccessRole[] = ["admin", "developer"];
const STATUSES: readonly AccountStatus[] = ["active", "disabled"];
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const NAME_MESSAGE = `Enter a name of 1 to ${MAX_NAME_LENGTH} characters, on one line.`;
const EMAIL_MESSAGE = "Enter an email like name@example.com, or leave it empty.";
const ROLE_MESSAGE = "Choose Admin or Developer.";
const STATUS_MESSAGE = "Choose active or disabled.";
const CODE_MESSAGE = "A code needs 8 to 64 letters or numbers.";

export function accountsJson(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: noStoreHeaders });
}

export function accountsErrorResponse(error: unknown, context: string) {
  const identityResponse = identityErrorResponse(error);

  if (identityResponse) {
    return identityResponse;
  }

  if (error instanceof AccountNotFoundError) {
    return notFoundErrorResponse(error.message);
  }

  if (error instanceof AccountCodeError) {
    return requestErrorResponse(error.message);
  }

  if (error instanceof AccountRuleError) {
    return conflictErrorResponse(error.message, false);
  }

  if (error instanceof AccountsNotReadyError) {
    return NextResponse.json(
      {
        error: { code: "INTERNAL_ERROR", message: error.message, retryable: false },
      } satisfies ApiErrorResponse,
      { status: 503, headers: noStoreHeaders },
    );
  }

  return internalErrorResponse(error, {
    context,
    fallbackMessage: "The account request failed. Try again.",
    retryable: true,
  });
}

// A built-in id or a generated UUID.
export function isAccountId(value: string): boolean {
  return isBuiltInAccountId(value) || UUID_PATTERN.test(value);
}

export function parseCreateAccountRequest(value: unknown): ParseResult<NewAccountInput> {
  const body = asObject(value);

  if (!body) {
    return invalid("Send the account's name and role.");
  }

  const name = readName(body.name);

  if (!name.ok) {
    return name;
  }

  const email = readEmail(body.email);

  if (!email.ok) {
    return email;
  }

  const role = readRole(body.role);

  if (!role.ok) {
    return role;
  }

  const code = readCode(body.code);

  if (!code.ok) {
    return code;
  }

  return {
    ok: true,
    value: { name: name.value, email: email.value, role: role.value, code: code.value },
  };
}

// Fields left out stay as they are; an empty or null email clears it.
export function parseUpdateAccountRequest(value: unknown): ParseResult<AccountPatch> {
  const body = asObject(value);

  if (!body) {
    return invalid("Send the fields to change.");
  }

  const patch: AccountPatch = {};

  if (body.name !== undefined) {
    const name = readName(body.name);

    if (!name.ok) {
      return name;
    }

    patch.name = name.value;
  }

  if (body.email !== undefined) {
    const email = readEmail(body.email);

    if (!email.ok) {
      return email;
    }

    patch.email = email.value;
  }

  if (body.role !== undefined) {
    const role = readRole(body.role);

    if (!role.ok) {
      return role;
    }

    patch.role = role.value;
  }

  if (body.status !== undefined) {
    if (!STATUSES.includes(body.status as AccountStatus)) {
      return invalid(STATUS_MESSAGE);
    }

    patch.status = body.status as AccountStatus;
  }

  return Object.keys(patch).length > 0 ? { ok: true, value: patch } : invalid("There is nothing to change.");
}

// An empty body generates a code.
export function parseNewAccountCodeRequest(value: unknown): ParseResult<NewCodeInput> {
  const body = asObject(value) ?? {};
  const code = readCode(body.code);

  return code.ok ? { ok: true, value: { code: code.value } } : code;
}

function readName(value: unknown): ParseResult<string> {
  const name = typeof value === "string" ? value.trim() : "";
  const length = [...name].length;

  if (length < 1 || length > MAX_NAME_LENGTH || hasControlCharacter(name)) {
    return invalid(NAME_MESSAGE);
  }

  return { ok: true, value: name };
}

// Optional: missing, null or empty means no email.
function readEmail(value: unknown): ParseResult<string | null> {
  if (value === undefined || value === null) {
    return { ok: true, value: null };
  }

  if (typeof value !== "string") {
    return invalid(EMAIL_MESSAGE);
  }

  const email = value.trim().toLowerCase();

  if (!email) {
    return { ok: true, value: null };
  }

  if (email.length > MAX_EMAIL_LENGTH || hasControlCharacter(email) || !EMAIL_PATTERN.test(email)) {
    return invalid(EMAIL_MESSAGE);
  }

  return { ok: true, value: email };
}

function readRole(value: unknown): ParseResult<AccessRole> {
  return ROLES.includes(value as AccessRole)
    ? { ok: true, value: value as AccessRole }
    : invalid(ROLE_MESSAGE);
}

// Optional: missing, null or empty means "generate one".
function readCode(value: unknown): ParseResult<string | null> {
  if (value === undefined || value === null) {
    return { ok: true, value: null };
  }

  if (typeof value !== "string" || value.length > MAX_CODE_INPUT_LENGTH) {
    return invalid(CODE_MESSAGE);
  }

  return { ok: true, value: value.trim() || null };
}

// Line breaks, tabs and other invisible control characters.
function hasControlCharacter(text: string): boolean {
  return [...text].some((character) => {
    const point = character.codePointAt(0) ?? 0;

    return point < 0x20 || (point >= 0x7f && point <= 0x9f);
  });
}

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function invalid(message: string): { ok: false; message: string } {
  return { ok: false, message };
}
