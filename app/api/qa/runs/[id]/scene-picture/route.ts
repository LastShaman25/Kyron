import { NextRequest } from "next/server";

import { requestErrorResponse } from "@/server/http/api-response";
import { getCurrentUser } from "@/server/identity/current-user";
import { isKyronId, isRecordId, qaErrorResponse, qaPicture, type QaRouteContext } from "@/server/qa/http";
import { getScenePicture } from "@/server/qa/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// At most two reads of the activity from Kyron (a kept link that expired is
// read again), each followed by a download of at most 20 s.
export const maxDuration = 60;

// GET ?activity=&scene=: a scene's picture for "Check content & scenes",
// loaded as the scene scrolls into view. Only the picture's bytes are sent;
// Kyron's signed link stays on the server.
export async function GET(request: NextRequest, context: QaRouteContext<{ id: string }>) {
  const { id } = await context.params;
  const activityId = request.nextUrl.searchParams.get("activity");
  const sceneId = request.nextUrl.searchParams.get("scene");

  if (!isRecordId(id)) {
    return requestErrorResponse("Run ID is invalid.");
  }

  if (!isKyronId(activityId) || !isKyronId(sceneId)) {
    return requestErrorResponse("Give the activity and scene as numbers.");
  }

  try {
    return qaPicture(await getScenePicture(id, activityId, sceneId, await getCurrentUser()));
  } catch (error) {
    return qaErrorResponse(error, "Scene picture failed");
  }
}
