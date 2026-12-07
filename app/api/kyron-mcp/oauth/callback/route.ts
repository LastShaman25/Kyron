import { after, NextRequest, NextResponse } from "next/server";

import {
  type CurrentUser,
  requireCurrentUserRole,
} from "@/server/identity/current-user";
import {
  pendingAuthorizationCookieOptions,
  redirectForOAuthError,
  redirectToKyronPage,
} from "@/server/kyron-mcp/oauth-redirects";
import {
  completeKyronAuthorization,
  PENDING_AUTHORIZATION_COOKIE,
} from "@/server/kyron-mcp/service";
import { logEvent } from "@/server/logging/writer";
import { restartChecksStoppedForKyronSignIn } from "@/server/qa/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Room for the QA checks that start again once the admin is sent back.
export const maxDuration = 300;

// No check starts again after this long, so the last one (it applies the
// course's video format in Kyron) still ends well within maxDuration. The
// worker's ticks start any left over.
const RESTART_WINDOW_MS = 180_000;
const MAX_RESTARTS = 20;

const MAX_OAUTH_DETAIL_LENGTH = 200;

export async function GET(request: NextRequest) {
  try {
    const user = await requireCurrentUserRole("admin");
    const response = await finishSignIn(request, user);

    clearPendingAuthorization(request, response);

    return response;
  } catch (error) {
    return redirectForOAuthError(request, error, "Kyron sign-in could not finish");
  }
}

async function finishSignIn(
  request: NextRequest,
  user: CurrentUser,
): Promise<NextResponse> {
  const parameters = request.nextUrl.searchParams;
  const oauthError = parameters.get("error");
  const code = parameters.get("code");
  const state = parameters.get("state");

  if (oauthError) {
    return redirectToKyronPage(request, {
      error: describeOAuthError(oauthError, parameters.get("error_description")),
    });
  }

  if (!code || !state) {
    return redirectToKyronPage(request, {
      error: "Kyron did not return a sign-in code. Try connecting again.",
    });
  }

  await completeKyronAuthorization({
    code,
    state,
    user,
    pendingCookieValue: request.cookies.get(PENDING_AUTHORIZATION_COOKIE)?.value,
  });

  // The QA checks that stopped because Kyron was not connected start again
  // after the admin is sent back, so the redirect does not wait on them.
  const deadline = Date.now() + RESTART_WINDOW_MS;

  after(() => restartStoppedChecks(user, deadline));

  return redirectToKyronPage(request, { connected: true });
}

async function restartStoppedChecks(user: CurrentUser, deadline: number): Promise<void> {
  try {
    await restartChecksStoppedForKyronSignIn({ deadline, limit: MAX_RESTARTS });
  } catch (error) {
    await logEvent({
      category: "qa",
      event: "qa.restart_failed",
      level: "warn",
      message: `QA could not look for checks to start again after Kyron was connected: ${error instanceof Error ? error.message : "unknown error"}`,
      actorId: user.id,
      actorRole: user.role,
    }).catch(() => undefined);
  }
}

function clearPendingAuthorization(
  request: NextRequest,
  response: NextResponse,
): void {
  response.cookies.set(PENDING_AUTHORIZATION_COOKIE, "", {
    ...pendingAuthorizationCookieOptions(request.nextUrl.protocol === "https:"),
    maxAge: 0,
  });
}

function describeOAuthError(error: string, description: string | null): string {
  if (error === "access_denied") {
    return "Kyron access was not granted.";
  }

  const detail = description
    ? `: ${description.slice(0, MAX_OAUTH_DETAIL_LENGTH)}`
    : "";

  return `Kyron sign-in was not completed (${error.slice(0, 60)}${detail}).`;
}
