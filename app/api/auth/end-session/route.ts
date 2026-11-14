import { NextRequest, NextResponse } from "next/server";

import { noStoreHeaders } from "@/server/http/api-response";
import { getSessionState, type SessionState } from "@/server/identity/current-user";
import { SESSION_COOKIE_NAME } from "@/server/identity/session-token";
import { logEvent } from "@/server/logging/writer";
import type { ApiErrorResponse } from "@/types/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Pages send a session that no longer works here (the account was disabled,
// given a new code, or removed). It clears the cookie and shows the sign-in
// page with a note, which ends the loop between /sign-in and /drafts.
//
// A session that still works goes back to /drafts with its cookie, so a link
// to this route can't sign anyone out. If the account can't be checked (the
// database is down), the cookie is kept and an error is returned.
export async function GET(request: NextRequest) {
  let state: SessionState;

  try {
    state = await getSessionState();
  } catch (error) {
    console.error("Session check failed", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });

    return NextResponse.json(
      {
        error: {
          code: "INTERNAL_ERROR",
          message: "Your session could not be checked. Try again in a moment.",
          retryable: true,
        },
      } satisfies ApiErrorResponse,
      { status: 503, headers: noStoreHeaders },
    );
  }

  if (state.status === "active") {
    return NextResponse.redirect(new URL("/drafts", request.url), {
      status: 303,
      headers: noStoreHeaders,
    });
  }

  if (request.cookies.has(SESSION_COOKIE_NAME)) {
    await logEvent({
      category: "auth",
      event: "auth.session_ended",
      message: "A session that no longer works was ended and its cookie cleared.",
      actorId: state.status === "ended" ? state.accountId : null,
      data: { reason: state.status === "ended" ? state.reason : "signed_out" },
    });
  }

  const response = NextResponse.redirect(new URL("/sign-in?ended=1", request.url), {
    status: 303,
    headers: noStoreHeaders,
  });

  response.cookies.delete(SESSION_COOKIE_NAME);

  return response;
}
