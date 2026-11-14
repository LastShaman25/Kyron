import { NextResponse } from "next/server";

import {
  kyronErrorResponse,
  noStoreHeaders,
  notFoundErrorResponse,
  requestErrorResponse,
} from "@/server/http/api-response";
import { DraftNotFoundError, syncCurrentUserDraft } from "@/server/drafts/kyron-drafts/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type DraftRouteContext = {
  params: Promise<{
    id: string;
  }>;
};

export async function GET(
  _request: Request,
  context: DraftRouteContext,
) {
  const { id: rawId } = await context.params;

  if (
    !/^[1-9]\d*$/.test(rawId) ||
    BigInt(rawId) > BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    return requestErrorResponse("Draft ID is invalid.");
  }

  try {
    const draft = await syncCurrentUserDraft(Number(rawId));

    return NextResponse.json(draft, {
      headers: noStoreHeaders,
    });
  } catch (error) {
    if (error instanceof DraftNotFoundError) {
      return notFoundErrorResponse(error.message);
    }

    return kyronErrorResponse(error, {
      context: "Kyron draft status request failed",
      fallbackMessage: "The Kyron draft status could not be loaded.",
    });
  }
}
