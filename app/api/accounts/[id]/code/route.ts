import { NextRequest } from "next/server";

import {
  type AccountRouteContext,
  accountsErrorResponse,
  accountsJson,
  isAccountId,
  parseNewAccountCodeRequest,
} from "@/server/accounts/http";
import { AccountNotFoundError, issueNewAccountCode } from "@/server/accounts/service";
import { requestErrorResponse } from "@/server/http/api-response";
import { hasSameOrigin } from "@/server/http/request-origin";
import { getSessionSecret } from "@/server/identity/auth-config";
import { requireCurrentUserRole } from "@/server/identity/current-user";
import {
  createSessionToken,
  SESSION_COOKIE_NAME,
  sessionCookieOptions,
} from "@/server/identity/session-token";
import type { AccountCodeResponse } from "@/types/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// A new code: the old one stops working and the account's sessions end. The
// code is in this response only; just its hash is stored.
export async function POST(request: NextRequest, context: AccountRouteContext) {
  if (!hasSameOrigin(request)) {
    return requestErrorResponse("Request origin is not allowed.", 403);
  }

  const { id } = await context.params;

  try {
    const user = await requireCurrentUserRole("admin");

    if (!isAccountId(id)) {
      throw new AccountNotFoundError();
    }

    const parsed = parseNewAccountCodeRequest(await request.json().catch(() => null));

    if (!parsed.ok) {
      return requestErrorResponse(parsed.message);
    }

    const issued = await issueNewAccountCode(id, parsed.value, user);
    const response = accountsJson(issued.response satisfies AccountCodeResponse);

    // Admins who give themselves a new code stay signed in: their cookie is
    // re-issued with the account's new session version.
    if (issued.response.account.isSelf) {
      const token = await createSessionToken(
        { sub: user.id, role: issued.response.account.role, ver: issued.sessionVersion },
        getSessionSecret(),
      );

      response.cookies.set(
        SESSION_COOKIE_NAME,
        token,
        sessionCookieOptions(request.nextUrl.protocol === "https:"),
      );
    }

    return response;
  } catch (error) {
    return accountsErrorResponse(error, "New account code failed");
  }
}
