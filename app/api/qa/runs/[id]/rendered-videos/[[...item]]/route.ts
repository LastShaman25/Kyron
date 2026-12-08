import { NextRequest } from "next/server";

import { isNarratedVideoPart } from "@/lib/rendered-videos";
import { notFoundErrorResponse, requestErrorResponse } from "@/server/http/api-response";
import { getCurrentUser } from "@/server/identity/current-user";
import { isCaptionLanguage } from "@/server/kyron-content/video-range";
import { isKyronId, isRecordId, qaErrorResponse, qaJson } from "@/server/qa/http";
import {
  getRenderedCaptions,
  getRenderedVideo,
  listRenderedVideos,
  type RenderedVideoRequest,
} from "@/server/qa/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// The list, the videos and their captions are one function, so a warm
// instance plays the videos from the Kyron reads the list made (Kyron allows
// about 22 reads a minute). The list reads every activity of the course; a
// range answer carries at most 8 MB, but a download streams the whole video.
export const maxDuration = 300;

type RenderedVideosContext = { params: Promise<{ id: string; item?: string[] }> };

// The rendered videos of a run's approved course, once its render finished.
// Kyron's signed links stay on the server.
// - GET …/rendered-videos: each narrated video's state, length and caption
//   languages, in course order (no links);
// - GET/HEAD …/rendered-videos/video?activity=&part=&render=: a range of one
//   video (the whole video without a Range header), for the page's player;
// - GET …/rendered-videos/captions?activity=&part=&render=&lang=: its WebVTT captions.
export async function GET(request: NextRequest, context: RenderedVideosContext) {
  const { id, item = [] } = await context.params;

  if (!isRecordId(id)) {
    return requestErrorResponse("Run ID is invalid.");
  }

  switch (item.join("/")) {
    case "":
      return listVideos(id);
    case "video":
      return video(request, id, false);
    case "captions":
      return captions(request, id);
    default:
      return notFoundErrorResponse("There is no such rendered video address.");
  }
}

export async function HEAD(request: NextRequest, context: RenderedVideosContext) {
  const { id, item = [] } = await context.params;

  if (!isRecordId(id)) {
    return requestErrorResponse("Run ID is invalid.");
  }

  return item.join("/") === "video" ? video(request, id, true) : new Response(null, { status: 405 });
}

async function listVideos(id: string) {
  try {
    return qaJson(await listRenderedVideos(id, await getCurrentUser()));
  } catch (error) {
    return qaErrorResponse(error, "Rendered video list failed");
  }
}

async function video(request: NextRequest, id: string, head: boolean) {
  const asked = videoRequest(request);

  if (!asked) {
    return requestErrorResponse("Give the activity as a number, a narrated video part and the render number.");
  }

  try {
    const answer = await getRenderedVideo(id, asked, await getCurrentUser(), {
      head,
      range: request.headers.get("range"),
      signal: request.signal,
    });

    return new Response(head ? null : answer.body, { status: answer.status, headers: answer.headers });
  } catch (error) {
    // The player moved on (a seek, or the page closed): nobody reads the answer.
    if (request.signal.aborted) {
      return new Response(null, { status: 499 });
    }

    return qaErrorResponse(error, "Rendered video failed");
  }
}

async function captions(request: NextRequest, id: string) {
  const asked = videoRequest(request);
  const language = request.nextUrl.searchParams.get("lang");

  if (!asked || !isCaptionLanguage(language)) {
    return requestErrorResponse("Give the activity as a number, a narrated video part, the render number and a caption language.");
  }

  try {
    const text = await getRenderedCaptions(id, asked, language, await getCurrentUser(), request.signal);

    return new Response(text, {
      headers: {
        "Content-Type": "text/vtt; charset=utf-8",
        "Cache-Control": "private, max-age=600",
        "Content-Disposition": "inline",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'",
      },
    });
  } catch (error) {
    if (request.signal.aborted) {
      return new Response(null, { status: 499 });
    }

    return qaErrorResponse(error, "Rendered captions failed");
  }
}

// activity: digits; part: a narrated video part; render: the render the
// page's list came from (1 or 2).
function videoRequest(request: NextRequest): RenderedVideoRequest | null {
  const activityId = request.nextUrl.searchParams.get("activity");
  const part = request.nextUrl.searchParams.get("part");
  const render = request.nextUrl.searchParams.get("render");

  if (!isKyronId(activityId) || !isNarratedVideoPart(part) || !render || !/^[1-9]\d{0,2}$/.test(render)) {
    return null;
  }

  return { activityId, part, render: Number(render) };
}
