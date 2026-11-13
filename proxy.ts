import { type NextRequest, NextResponse } from "next/server";

import { getSessionSecret } from "@/server/identity/auth-config";
import { requiresSignIn } from "@/server/identity/protected-routes";
import {
  SESSION_COOKIE_NAME,
  verifySessionToken,
} from "@/server/identity/session-token";

export default async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const signedIn = await hasValidSession(request);

  if (signedIn && pathname.startsWith("/sign-in")) {
    return NextResponse.redirect(new URL("/drafts", request.url));
  }

  if (signedIn || !requiresSignIn(pathname)) {
    return NextResponse.next();
  }

  if (pathname.startsWith("/api/")) {
    return NextResponse.json(
      {
        error: {
          code: "UNAUTHORIZED",
          message: "Sign in to continue.",
          retryable: false,
        },
      },
      { status: 401 },
    );
  }

  const signInUrl = new URL("/sign-in", request.url);
  signInUrl.searchParams.set("redirect_url", `${pathname}${search}`);

  return NextResponse.redirect(signInUrl);
}

async function hasValidSession(request: NextRequest): Promise<boolean> {
  const token = request.cookies.get(SESSION_COOKIE_NAME)?.value;

  if (!token) {
    return false;
  }

  return (await verifySessionToken(token, getSessionSecret())) !== null;
}

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
