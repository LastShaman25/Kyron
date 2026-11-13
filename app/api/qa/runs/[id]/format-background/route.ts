import { requestErrorResponse } from "@/server/http/api-response";
import { getCurrentUser } from "@/server/identity/current-user";
import { isRecordId, qaErrorResponse, qaPicture, type QaRouteContext } from "@/server/qa/http";
import { getFormatBackground } from "@/server/qa/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The CPE or Stevens template's background page behind every scene, from the
// app's own file, for "Check content & scenes". Kyron is not read.
export async function GET(_request: Request, context: QaRouteContext<{ id: string }>) {
  const { id } = await context.params;

  if (!isRecordId(id)) {
    return requestErrorResponse("Run ID is invalid.");
  }

  try {
    return qaPicture(await getFormatBackground(id, await getCurrentUser()));
  } catch (error) {
    return qaErrorResponse(error, "Template background failed");
  }
}
