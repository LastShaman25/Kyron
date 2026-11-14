import { NextRequest } from "next/server";

import {
  accountsErrorResponse,
  accountsJson,
  parseCreateAccountRequest,
} from "@/server/accounts/http";
import { createAccount, listAccountItems } from "@/server/accounts/service";
import { requestErrorResponse } from "@/server/http/api-response";
import { hasSameOrigin } from "@/server/http/request-origin";
import { requireCurrentUserRole } from "@/server/identity/current-user";
import type { AccountCodeResponse, AccountListResponse } from "@/types/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const user = await requireCurrentUserRole("admin");

    return accountsJson((await listAccountItems(user)) satisfies AccountListResponse);
  } catch (error) {
    return accountsErrorResponse(error, "Account list failed");
  }
}

// The new account's code is in this response only; just its hash is stored.
export async function POST(request: NextRequest) {
  if (!hasSameOrigin(request)) {
    return requestErrorResponse("Request origin is not allowed.", 403);
  }

  try {
    const user = await requireCurrentUserRole("admin");
    const parsed = parseCreateAccountRequest(await request.json().catch(() => null));

    if (!parsed.ok) {
      return requestErrorResponse(parsed.message);
    }

    return accountsJson((await createAccount(parsed.value, user)) satisfies AccountCodeResponse, 201);
  } catch (error) {
    return accountsErrorResponse(error, "Account creation failed");
  }
}
