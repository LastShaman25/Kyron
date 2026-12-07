import "server-only";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";

import { builtInAccount, findSessionAccount } from "@/server/accounts/repository";
import type { SessionAccount } from "@/server/accounts/types";
import type { UserRole, WorkspaceAccount } from "@/types/api";

import { getSessionSecret } from "./auth-config";
import {
  END_SESSION_PATH,
  SESSION_COOKIE_NAME,
  type SessionClaims,
  verifySessionToken,
} from "./session-token";

export type CurrentUser = {
  id: string;
  name: string;
  email: string;
  role: UserRole;
};

// Why a cookie no longer signs anyone in.
export type SessionEndReason =
  | "invalid_token"
  | "account_missing"
  | "account_disabled"
  | "version_changed";

export type SessionState =
  | { status: "signed_out" }
  | { status: "ended"; reason: SessionEndReason; accountId: string | null }
  | { status: "active"; user: CurrentUser };

export class AuthenticationRequiredError extends Error {
  constructor() {
    super("No authenticated user was found.");
    this.name = "AuthenticationRequiredError";
  }
}

export class ForbiddenError extends Error {
  constructor(message = "Your role does not allow this action.") {
    super(message);
    this.name = "ForbiddenError";
  }
}

export async function getCurrentUser(): Promise<CurrentUser> {
  const state = await readSessionState();

  if (state.status !== "active") {
    throw new AuthenticationRequiredError();
  }

  return { ...state.user };
}

export async function requireCurrentUserRole(
  ...roles: UserRole[]
): Promise<CurrentUser> {
  const user = await getCurrentUser();

  if (!roles.includes(user.role)) {
    throw new ForbiddenError();
  }

  return user;
}

// For pages: an ended session goes to the end-session route, which clears
// the cookie and shows the sign-in page, instead of an error page.
export async function getPageUser(): Promise<CurrentUser> {
  const state = await readSessionState();

  if (state.status !== "active") {
    redirect(END_SESSION_PATH);
  }

  return { ...state.user };
}

export async function getWorkspaceAccount(): Promise<WorkspaceAccount | null> {
  const state = await readSessionState();

  if (state.status !== "active") {
    return null;
  }

  return { name: state.user.name, role: state.user.role };
}

// Throws on database errors for accounts other than the built-in ones: an
// outage must not look like a signed-out user.
export async function getSessionState(): Promise<SessionState> {
  return readSessionState();
}

// The session holds only who signed in and the account's session version.
// Name, email, role and status come from the account on each request, so a
// role change applies at once and a disabled account or new code ends older
// sessions. React's cache keeps it to one lookup per page render.
const readSessionState = cache(async (): Promise<SessionState> => {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;

  if (!token) {
    return { status: "signed_out" };
  }

  const claims = await verifySessionToken(token, getSessionSecret());

  if (!claims) {
    return { status: "ended", reason: "invalid_token", accountId: null };
  }

  const account = await sessionAccount(claims);
  const user = sessionUserFromAccount(claims, account);

  if (user) {
    return { status: "active", user };
  }

  return {
    status: "ended",
    reason: !account
      ? "account_missing"
      : account.status !== "active"
        ? "account_disabled"
        : "version_changed",
    accountId: claims.sub,
  };
});

// The account behind a session. The built-in accounts are the env's: while
// the database cannot be read, their sessions stay valid as the env defines
// them (a disable or "end sessions" cannot be seen until it answers again).
// Any other account needs the database, and an outage is an error, never a
// sign-out.
async function sessionAccount(claims: SessionClaims): Promise<SessionAccount | null> {
  try {
    return await findSessionAccount(claims.sub);
  } catch (error) {
    const builtIn = builtInAccount(claims.sub);

    if (!builtIn) {
      throw error;
    }

    return { ...builtIn, sessionVersion: claims.ver };
  }
}

// The signed-in user, or null when the account no longer accepts this
// session: missing, disabled, or its session version has moved on.
export function sessionUserFromAccount(
  claims: Pick<SessionClaims, "sub" | "ver">,
  account: SessionAccount | null,
): CurrentUser | null {
  if (
    !account ||
    account.id !== claims.sub ||
    account.status !== "active" ||
    account.sessionVersion !== claims.ver
  ) {
    return null;
  }

  return {
    id: account.id,
    name: account.name,
    // Drafts store the creator's email in NOT NULL columns.
    email: account.email ?? "",
    role: account.role,
  };
}
