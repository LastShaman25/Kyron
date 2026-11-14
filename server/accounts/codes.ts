import "server-only";

import { createHash, randomInt as cryptoRandomInt } from "node:crypto";

// Account codes: what people type to sign in. Only a hash is ever stored.

// No look-alike characters: I, L, O, 0 and 1 are left out.
export const ACCOUNT_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

const GROUPS = 3;
const GROUP_LENGTH = 4;
const HASH_PREFIX = "cpe-access-code:v1:";
const MIN_TYPED_LENGTH = 8;
const MAX_TYPED_LENGTH = 64;

// Spaces and dashes (including the typographic dashes a word processor
// may substitute) are ignored when a code is typed.
const IGNORED_CHARACTERS = /[\s\-‐-―−]/g;

// A new code in the form XXXX-XXXX-XXXX (about 59 bits of randomness).
export function generateAccountCode(
  randomInt: (max: number) => number = cryptoRandomInt,
): string {
  const groups: string[] = [];

  for (let group = 0; group < GROUPS; group += 1) {
    let text = "";

    for (let index = 0; index < GROUP_LENGTH; index += 1) {
      text += ACCOUNT_CODE_ALPHABET[randomInt(ACCOUNT_CODE_ALPHABET.length)];
    }

    groups.push(text);
  }

  return groups.join("-");
}

// Codes ignore case, spaces and dashes.
export function normalizeAccountCode(code: string): string {
  return code.trim().replace(IGNORED_CHARACTERS, "").toUpperCase();
}

// Takes a normalized code.
export function hashAccountCode(normalized: string): string {
  return createHash("sha256").update(`${HASH_PREFIX}${normalized}`, "utf8").digest("hex");
}

export type TypedAccountCodeCheck =
  | { ok: true; code: string }
  | { ok: false; reason: "format" | "reserved"; message: string };

// Checks a code the admin typed instead of generating one. Returns the
// normalized code to hash. The env codes are reserved for the built-in
// accounts, so an account code may not match one (ignoring case, spaces
// and dashes).
export function checkTypedAccountCode(
  code: string,
  envCodes: { admin: string; developer: string | null },
): TypedAccountCodeCheck {
  const normalized = normalizeAccountCode(code);

  if (
    normalized.length < MIN_TYPED_LENGTH ||
    normalized.length > MAX_TYPED_LENGTH ||
    !/^[A-Z0-9]+$/.test(normalized)
  ) {
    return {
      ok: false,
      reason: "format",
      message: `A code needs ${MIN_TYPED_LENGTH} to ${MAX_TYPED_LENGTH} letters or numbers. Spaces and dashes are ignored.`,
    };
  }

  const reserved = [envCodes.admin, envCodes.developer]
    .filter((value): value is string => value !== null)
    .map(normalizeAccountCode);

  if (reserved.includes(normalized)) {
    return {
      ok: false,
      reason: "reserved",
      message: "That code is kept for a built-in account. Choose another.",
    };
  }

  return { ok: true, code: normalized };
}
