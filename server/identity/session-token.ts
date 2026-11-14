// Uses Web Crypto so proxy.ts and route handlers can share it.

import { isAccessRole } from "@/lib/roles";
import type { AccessRole } from "@/types/api";

export const SESSION_COOKIE_NAME = "cpe_session";
export const SESSION_LIFETIME_SECONDS = 12 * 60 * 60;

// Pages send an ended session here: it clears the cookie and shows the
// sign-in page with a note, instead of bouncing between pages.
export const END_SESSION_PATH = "/api/auth/end-session";

export type SessionClaims = {
  sub: string;
  // Informational: each request takes the role from the account.
  role: AccessRole;
  // The account's session version when the cookie was issued. A new code or
  // disabling the account raises the version, which ends older sessions.
  ver: number;
  iat: number;
  exp: number;
};

export async function createSessionToken(
  { sub, role, ver }: Pick<SessionClaims, "sub" | "role" | "ver">,
  secret: string,
  now = Date.now(),
): Promise<string> {
  if (!isSessionVersion(ver)) {
    throw new Error("A session version must be a whole number of at least 1.");
  }

  const issuedAt = Math.floor(now / 1000);
  const claims = {
    sub,
    role,
    ver,
    iat: issuedAt,
    exp: issuedAt + SESSION_LIFETIME_SECONDS,
  } satisfies SessionClaims;
  const payload = base64UrlEncode(
    new TextEncoder().encode(JSON.stringify(claims)),
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    await importSigningKey(secret),
    new TextEncoder().encode(payload),
  );

  return `${payload}.${base64UrlEncode(new Uint8Array(signature))}`;
}

export async function verifySessionToken(
  token: string,
  secret: string,
  now = Date.now(),
): Promise<SessionClaims | null> {
  const [payload, signature, extra] = token.split(".");

  if (!payload || !signature || extra !== undefined) {
    return null;
  }

  const signatureBytes = base64UrlDecode(signature);

  if (!signatureBytes) {
    return null;
  }

  const valid = await crypto.subtle.verify(
    "HMAC",
    await importSigningKey(secret),
    signatureBytes,
    new TextEncoder().encode(payload),
  );

  if (!valid) {
    return null;
  }

  const claims = parseClaims(base64UrlDecode(payload));

  if (!claims || claims.exp <= Math.floor(now / 1000)) {
    return null;
  }

  return claims;
}

export function sessionCookieOptions(secure: boolean) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    maxAge: SESSION_LIFETIME_SECONDS,
    secure,
  };
}

async function importSigningKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

function parseClaims(bytes: Uint8Array | null): SessionClaims | null {
  if (!bytes) {
    return null;
  }

  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));

    if (
      typeof value === "object" &&
      value !== null &&
      "sub" in value &&
      "role" in value &&
      "iat" in value &&
      "exp" in value &&
      typeof value.sub === "string" &&
      isAccessRole(value.role) &&
      typeof value.iat === "number" &&
      typeof value.exp === "number"
    ) {
      // Cookies issued before session versions existed carry no "ver"; they
      // match the first version, so nobody is signed out by the change.
      const ver = "ver" in value ? value.ver : 1;

      if (!isSessionVersion(ver)) {
        return null;
      }

      return {
        sub: value.sub,
        role: value.role,
        ver,
        iat: value.iat,
        exp: value.exp,
      };
    }
  } catch {
    // Malformed payloads are treated the same as invalid signatures.
  }

  return null;
}

function isSessionVersion(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(value: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) {
    return null;
  }

  try {
    const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = new Uint8Array(binary.length);

    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }

    return bytes;
  } catch {
    return null;
  }
}
