import { parseJsonResponse } from "@/features/drafts/shared/api-response";
import type {
  CreateQaDefectRequest,
  ProductionJobListResponse,
  QaAuditRequest,
  QaCourseReviewResponse,
  QaDefect,
  QaDefectListResponse,
  QaDomain,
  QaEscalationListResponse,
  QaFindingDecisionRequest,
  QaHumanCheckRequest,
  QaMetricsResponse,
  QaRenderedVideosResponse,
  QaRubricListResponse,
  QaRunDetailResponse,
  QaRunListResponse,
  QaWorkspaceQaResponse,
} from "@/types/api";

export function listQaRuns(signal?: AbortSignal) {
  return getJson<QaRunListResponse>("/api/qa/runs", signal);
}

export function getWorkspaceQa(workspaceId: string, signal?: AbortSignal) {
  return getJson<QaWorkspaceQaResponse>(`/api/qa/workspaces/${workspaceId}`, signal);
}

export function startWorkspaceSetupCheck(workspaceId: string) {
  return postJson<QaWorkspaceQaResponse>(`/api/qa/workspaces/${workspaceId}/setup-check`, {});
}

export function applyWorkspaceSetupSuggestion(workspaceId: string, findingId: string) {
  return postJson<QaWorkspaceQaResponse>(
    `/api/qa/workspaces/${workspaceId}/setup-findings/${findingId}/apply`,
    {},
  );
}

export function submitWorkspaceLessonContent(workspaceId: string, packet: unknown) {
  return postJson<QaWorkspaceQaResponse>(`/api/qa/workspaces/${workspaceId}/lesson-content`, {
    packet,
  });
}

export function getQaMetrics(signal?: AbortSignal) {
  return getJson<QaMetricsResponse>("/api/qa/metrics", signal);
}

export function getQaRun(runId: string, signal?: AbortSignal) {
  return getJson<QaRunDetailResponse>(`/api/qa/runs/${runId}`, signal);
}

// The course content of the run's approval snapshot, fetched once per snapshot.
export function getCourseReview(runId: string, signal?: AbortSignal) {
  return getJson<QaCourseReviewResponse>(`/api/qa/runs/${runId}/course-review`, signal);
}

// Picture addresses for <img>, loaded as each scene scrolls into view on
// "Check content & scenes". The server reads the scene's picture from Kyron;
// the link never reaches the page.
export function scenePictureUrl(runId: string, activityId: string, sceneId: string): string {
  return `/api/qa/runs/${encodeURIComponent(runId)}/scene-picture?${new URLSearchParams({ activity: activityId, scene: sceneId })}`;
}

// The rendered videos of the run's approved course, once its render finished.
export function getRenderedVideos(runId: string, signal?: AbortSignal) {
  return getJson<QaRenderedVideosResponse>(`/api/qa/runs/${runId}/rendered-videos`, signal);
}

// A rendered video and its captions for <video> and <track>: the server
// streams them from Kyron; the link never reaches the page. The render number
// makes a re-render's videos new addresses, so the browser never plays (or
// keeps) the earlier render's as them.
export function renderedVideoUrl(runId: string, activityId: string, part: string, render: number): string {
  return `/api/qa/runs/${encodeURIComponent(runId)}/rendered-videos/video?${new URLSearchParams({
    activity: activityId,
    part,
    render: String(render),
  })}`;
}

export function renderedCaptionsUrl(runId: string, activityId: string, part: string, render: number, language: string): string {
  return `/api/qa/runs/${encodeURIComponent(runId)}/rendered-videos/captions?${new URLSearchParams({
    activity: activityId,
    part,
    render: String(render),
    lang: language,
  })}`;
}

// The CPE or Stevens template's background page, from the app's own file.
export function formatBackgroundUrl(runId: string): string {
  return `/api/qa/runs/${encodeURIComponent(runId)}/format-background`;
}

export function listQaEscalations(signal?: AbortSignal) {
  return getJson<QaEscalationListResponse>("/api/qa/escalations", signal);
}

export function listQaRubrics(signal?: AbortSignal) {
  return getJson<QaRubricListResponse>("/api/qa/rubrics", signal);
}

export function rerunQaRun(runId: string) {
  return postJson<QaRunDetailResponse>(`/api/qa/runs/${runId}/rerun`, {});
}

// Lets video rendering start for a reviewed template (uses Kyron credits).
export function approveQaRender(runId: string) {
  return postJson<QaRunDetailResponse>(`/api/qa/runs/${runId}/approve-render`, {});
}

export function advanceQaRun(runId: string, signal?: AbortSignal) {
  return postJson<QaRunDetailResponse>(`/api/qa/runs/${runId}/advance`, {}, signal);
}

export function decideQaFinding(
  runId: string,
  findingId: string,
  request: QaFindingDecisionRequest,
) {
  return postJson<QaRunDetailResponse>(
    `/api/qa/runs/${runId}/findings/${findingId}/decision`,
    request,
  );
}

export function recordQaHumanCheck(
  runId: string,
  criterionId: string,
  request: QaHumanCheckRequest,
) {
  return postJson<QaRunDetailResponse>(
    `/api/qa/runs/${runId}/human-checks/${criterionId}`,
    request,
  );
}

export function recordQaAudit(runId: string, request: QaAuditRequest) {
  return postJson<QaRunDetailResponse>(`/api/qa/runs/${runId}/audit`, request);
}

export function contentVersionDownloadUrl(versionId: string): string {
  return `/api/qa/content-versions/${versionId}?download=1`;
}

export function listProductionJobs(signal?: AbortSignal) {
  return getJson<ProductionJobListResponse>("/api/production", signal);
}

export function listQaDefects(signal?: AbortSignal) {
  return getJson<QaDefectListResponse>("/api/qa/defects", signal);
}

export function createQaDefect(request: CreateQaDefectRequest) {
  return postJson<QaDefect>("/api/qa/defects", request);
}

export function defectsExportUrl(format: "csv" | "json"): string {
  return `/api/qa/defects/export?format=${format}`;
}

export function approveQaRubric(domain: QaDomain) {
  return postJson<QaRubricListResponse>(`/api/qa/rubrics/${domain}/approve`, {});
}

export async function uploadQaMedia(runId: string, file: File) {
  const body = new FormData();
  body.append("file", file);

  const response = await fetch(`/api/qa/runs/${runId}/media`, {
    method: "POST",
    body,
    cache: "no-store",
    credentials: "same-origin",
  });

  return parseJsonResponse<QaRunDetailResponse>(response);
}

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    cache: "no-store",
    credentials: "same-origin",
    signal,
  });

  return parseJsonResponse<T>(response);
}

async function postJson<T>(url: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
    credentials: "same-origin",
    signal,
  });

  return parseJsonResponse<T>(response);
}
