import { requestErrorResponse } from "@/server/http/api-response";
import { getCurrentUser } from "@/server/identity/current-user";
import { isRecordId, qaErrorResponse, qaJson, type QaRouteContext } from "@/server/qa/http";
import { getCourseReview } from "@/server/qa/service";
import type { QaCourseReviewResponse } from "@/types/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A check from before the review was kept reads the course from Kyron once.
export const maxDuration = 120;

// The course content the person checks before approving ("Check content &
// scenes"). Read-only; kept apart from the polled run detail.
export async function GET(_request: Request, context: QaRouteContext<{ id: string }>) {
  const { id } = await context.params;

  if (!isRecordId(id)) {
    return requestErrorResponse("Run ID is invalid.");
  }

  try {
    return qaJson((await getCourseReview(id, await getCurrentUser())) satisfies QaCourseReviewResponse);
  } catch (error) {
    return qaErrorResponse(error, "Course review failed");
  }
}
