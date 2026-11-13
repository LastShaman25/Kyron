import { NextRequest } from "next/server";

import { requestErrorResponse } from "@/server/http/api-response";
import { hasSameOrigin } from "@/server/http/request-origin";
import { getCurrentUser } from "@/server/identity/current-user";
import { isRecordId, qaErrorResponse, qaJson, type QaRouteContext } from "@/server/qa/http";
import { applySetupSuggestion } from "@/server/qa/service";
import type { QaWorkspaceQaResponse } from "@/types/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Applies one course-setup suggestion from the draft page.
export async function POST(
  request: NextRequest,
  context: QaRouteContext<{ id: string; findingId: string }>,
) {
  if (!hasSameOrigin(request)) {
    return requestErrorResponse("Request origin is not allowed.", 403);
  }

  const { id, findingId } = await context.params;

  if (!isRecordId(id) || !isRecordId(findingId)) {
    return requestErrorResponse("Workspace or finding ID is invalid.");
  }

  try {
    return qaJson(
      (await applySetupSuggestion(id, findingId, await getCurrentUser())) satisfies QaWorkspaceQaResponse,
    );
  } catch (error) {
    return qaErrorResponse(error, "The suggestion could not be applied");
  }
}
