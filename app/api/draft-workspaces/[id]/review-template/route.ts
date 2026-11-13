import { NextRequest, NextResponse } from "next/server";

import {
  BuildNotReviewableError,
  reviewKyronBuildForCurrentUser,
} from "@/server/drafts/kyron-drafts/service";
import {
  conflictErrorResponse,
  internalErrorResponse,
  noStoreHeaders,
  requestErrorResponse,
} from "@/server/http/api-response";
import { hasSameOrigin } from "@/server/http/request-origin";
import { KyronMcpError } from "@/server/kyron-mcp/errors";
import { isRecordId } from "@/server/qa/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ id: string }>;
};

// Goes on to QA and the template review for a build where Kyron generated
// the content but its own video render failed. Free: read-only checks, then QA.
export async function POST(request: NextRequest, context: RouteContext) {
  if (!hasSameOrigin(request)) {
    return requestErrorResponse("Request origin is not allowed.", 403);
  }

  const { id } = await context.params;

  if (!isRecordId(id)) {
    return requestErrorResponse("Draft workspace ID is invalid.");
  }

  try {
    return NextResponse.json(await reviewKyronBuildForCurrentUser(id), { headers: noStoreHeaders });
  } catch (error) {
    if (error instanceof BuildNotReviewableError) {
      return conflictErrorResponse(error.message, false);
    }

    if (error instanceof KyronMcpError) {
      return conflictErrorResponse(error.message, true);
    }

    return internalErrorResponse(error, {
      context: "Content and scenes check start failed",
      fallbackMessage: "The QA check could not start.",
      retryable: true,
    });
  }
}
