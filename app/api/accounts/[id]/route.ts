import { NextRequest } from "next/server";

import {
  type AccountRouteContext,
  accountsErrorResponse,
  accountsJson,
  isAccountId,
  parseUpdateAccountRequest,
} from "@/server/accounts/http";
import { AccountNotFoundError, updateAccount } from "@/server/accounts/service";
import { requestErrorResponse } from "@/server/http/api-response";
import { hasSameOrigin } from "@/server/http/request-origin";
import { requireCurrentUserRole } from "@/server/identity/current-user";
import type { AccountResponse } from "@/types/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Edit, disable or enable an account. Disabling ends its sessions.
export async function PATCH(request: NextRequest, context: AccountRouteContext) {
  if (!hasSameOrigin(request)) {
    return requestErrorResponse("Request origin is not allowed.", 403);
  }

  const { id } = await context.params;

  try {
    const user = await requireCurrentUserRole("admin");

    if (!isAccountId(id)) {
      throw new AccountNotFoundError();
    }

    const parsed = parseUpdateAccountRequest(await request.json().catch(() => null));

    if (!parsed.ok) {
      return requestErrorResponse(parsed.message);
    }

    return accountsJson((await updateAccount(id, parsed.value, user)) satisfies AccountResponse);
  } catch (error) {
    return accountsErrorResponse(error, "Account update failed");
  }
}
