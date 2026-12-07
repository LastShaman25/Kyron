import { NextRequest, NextResponse } from "next/server";

import { hashAccountCode, normalizeAccountCode } from "@/server/accounts/codes";
import {
  builtInAccount,
  signInBuiltIn,
  signInWithCodeHash,
} from "@/server/accounts/repository";
import type { SessionAccount } from "@/server/accounts/types";
import { getAccessCodes } from "@/server/env";
import {
  internalErrorResponse,
  noStoreHeaders,
  rateLimitedErrorResponse,
  requestErrorResponse,
  unauthorizedErrorResponse,
} from "@/server/http/api-response";
import { clientAddress, hasSameOrigin } from "@/server/http/request-origin";
import {
  ACCESS_IDENTITIES,
  resolveAccessCode,
  signInAttemptLimiter,
} from "@/server/identity/access-codes";
import { getSessionSecret } from "@/server/identity/auth-config";
import {
  createSessionToken,
  SESSION_COOKIE_NAME,
  sessionCookieOptions,
} from "@/server/identity/session-token";
import { logEvent } from "@/server/logging/writer";
import type { AccessCodeSignInResponse } from "@/types/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_CODE_LENGTH = 200;

type SignInMethod = "env_admin" | "env_developer" | "account";

const METHOD_LABELS: Record<SignInMethod, string> = {
  env_admin: "the admin access code",
  env_developer: "the shared developer access code",
  account: "their account code",
};

// The code itself is never logged, stored or returned: env codes are compared
// in memory, and account codes are looked up by their hash.
export async function POST(request: NextRequest) {
  if (!hasSameOrigin(request)) {
    return requestErrorResponse("Request origin is not allowed.", 403);
  }

  const attemptKey = clientAddress(request);
  const attempt = signInAttemptLimiter.check(attemptKey);

  if (!attempt.allowed) {
    await logEvent({
      category: "auth",
      event: "auth.sign_in.locked",
      level: "warn",
      message: "Access-code sign-in refused while locked out after repeated wrong codes.",
      data: { attemptKey },
    });

    return rateLimitedErrorResponse(
      "Too many incorrect codes. Try again in a minute.",
      attempt.retryAfterSeconds,
    );
  }

  const code = await readAccessCode(request);

  if (!code) {
    return requestErrorResponse("Enter an access code.");
  }

  let signIn: SignInResult;

  try {
    signIn = await findAccount(code);
  } catch (error) {
    return internalErrorResponse(error, {
      context: "Access-code sign-in failed",
      fallbackMessage: "Sign-in failed. Try again.",
      retryable: true,
    });
  }

  const { account, method, recorded } = signIn;

  if (!account) {
    signInAttemptLimiter.recordFailure(attemptKey);
    await logEvent({
      category: "auth",
      event: "auth.sign_in.rejected",
      level: "warn",
      message:
        method === "env_developer"
          ? "Access-code sign-in rejected: the shared developer code is turned off because CPE Test is disabled."
          : "Access-code sign-in rejected: the code did not match.",
      data: { attemptKey },
    });

    return unauthorizedErrorResponse("That access code is not valid.");
  }

  signInAttemptLimiter.reset(attemptKey);

  await logEvent({
    category: "auth",
    event: "auth.sign_in",
    level: recorded ? "info" : "warn",
    message: recorded
      ? `${account.name} signed in with ${METHOD_LABELS[method]}.`
      : `${account.name} signed in with ${METHOD_LABELS[method]} while the database could not be reached, so the sign-in was not recorded.`,
    actorId: account.id,
    actorRole: account.role,
    data: recorded ? { method } : { method, databaseUnreachable: true },
  });

  const token = await createSessionToken(
    { sub: account.id, role: account.role, ver: account.sessionVersion },
    getSessionSecret(),
  );
  const response = NextResponse.json(
    {
      user: { name: account.name, role: account.role },
    } satisfies AccessCodeSignInResponse,
    { headers: noStoreHeaders },
  );

  response.cookies.set(
    SESSION_COOKIE_NAME,
    token,
    sessionCookieOptions(request.nextUrl.protocol === "https:"),
  );

  return response;
}

type SignInResult = {
  account: SessionAccount | null;
  method: SignInMethod;
  // False when the database could not be reached to record the sign-in.
  recorded: boolean;
};

// The env admin code signs in as CPE Admin; the env developer code as CPE
// Test unless that account is disabled. The env decides who they are: the
// database only records the sign-in and keeps a disabled CPE Test out, so
// when it cannot be reached they sign in all the same (a disable cannot be
// seen then). Any other code is looked up among active accounts, ignoring
// case, spaces and dashes, and needs the database.
async function findAccount(code: string): Promise<SignInResult> {
  const role = resolveAccessCode(code, getAccessCodes());

  if (role) {
    const identity = ACCESS_IDENTITIES[role];
    const method = role === "admin" ? "env_admin" : "env_developer";

    try {
      return { account: await signInBuiltIn(identity), method, recorded: true };
    } catch {
      return { account: builtInAccount(identity.id), method, recorded: false };
    }
  }

  const normalized = normalizeAccountCode(code);

  return {
    account: normalized ? await signInWithCodeHash(hashAccountCode(normalized)) : null,
    method: "account",
    recorded: true,
  };
}

async function readAccessCode(request: NextRequest): Promise<string | null> {
  try {
    const body: unknown = await request.json();

    if (
      typeof body === "object" &&
      body !== null &&
      "code" in body &&
      typeof body.code === "string" &&
      body.code.trim() &&
      body.code.length <= MAX_CODE_LENGTH
    ) {
      return body.code;
    }
  } catch {
    // A malformed body is reported the same way as a missing code.
  }

  return null;
}
