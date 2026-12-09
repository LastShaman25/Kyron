import { strToU8, Zip, ZipPassThrough } from "fflate";

import { renderedCaptionsUrl, renderedVideoUrl } from "@/features/qa/api";
import type { VideoTopic } from "@/features/template-review/render-view";
import type { KyronCourseReview } from "@/types/api";

// "Download all videos" on step 5: one ZIP of the rendered videos, built in
// the browser. Each video comes through the app's own video address in pieces
// of at most 8 MB (the most one of its answers carries), so no request runs
// long enough to be cut off and Kyron's links stay on the server. Videos come
// one at a time, so Kyron is read no faster than when the page plays them.

// The most one answer of the video address carries.
export const DOWNLOAD_PIECE_BYTES = 8 * 1024 * 1024;
// Tries per piece (and per caption file): the first and two more.
const RETRY_DELAYS_MS = [1_000, 3_000];

export type ZipVideo = {
  activityId: string;
  part: string;
  // The video's path in the ZIP without ".mp4": "1. Topic/01 Video - Name".
  path: string;
  // As the page names the video, for messages.
  label: string;
  captionLanguages: string[];
};

export type VideoZipPlan = {
  fileName: string;
  videos: ZipVideo[];
  // Videos on the page that are not rendered (yet), so not in the ZIP.
  left: number;
};

export type VideoDownloadProgress = {
  // 1-based: the video being downloaded.
  video: number;
  videoCount: number;
  // Video bytes downloaded so far, all videos.
  bytes: number;
  // 0 to 1, by videos done plus the part of the current one.
  fraction: number;
};

export type VideoZip = {
  blob: Blob;
  // Videos whose captions could not be downloaded (the ZIP has the video).
  withoutCaptions: string[];
};

export class VideoDownloadError extends Error {
  readonly retryable: boolean;

  constructor(message: string, retryable: boolean) {
    super(message);
    this.name = "VideoDownloadError";
    this.retryable = retryable;
  }
}

// Lengths that keep the unpacked paths under Windows' 260-character limit
// (Downloads folder, ZIP folder, topic folder, file, ".en.vtt").
const ZIP_NAME_LENGTH = 60;
const FOLDER_LENGTH = 50;
const FILE_LENGTH = 80;

// The ZIP's name and the path of each rendered video, by topic in course
// order. Only rendered videos are in it; the others are counted in `left`.
export function videoZipPlan(courseName: string | null, topics: VideoTopic[]): VideoZipPlan {
  const ready = topics.flatMap((topic) => topic.items.filter((item) => item.video.status === "ready").map((item) => ({ topic, item })));
  const all = topics.reduce((count, topic) => count + topic.items.length, 0);
  const width = Math.max(2, String(ready.length).length);
  const folders = new Map<string, string>();
  const taken = new Set<string>();

  const videos = ready.map(({ item, topic }, index) => {
    const folder = folders.get(topic.key) ?? unique(safeName(topicFolder(topic), FOLDER_LENGTH, "Topic"), taken);
    const activity = item.asset.activity.name || `Activity ${item.asset.activity.id}`;
    const number = String(index + 1).padStart(width, "0");
    // A long name is cut, never the part, so an asset's two videos keep apart.
    const prefix = `${number} ${item.asset.kindLabel} - `;
    const suffix = item.showPart ? ` - ${item.partLabel}` : "";
    const name = safeName(activity, Math.max(20, FILE_LENGTH - prefix.length - suffix.length), `Activity ${item.asset.activity.id}`);
    const file = safeName(`${prefix}${name}${suffix}`, FILE_LENGTH, `${number} Video`);

    folders.set(topic.key, folder);

    return {
      activityId: item.video.activityId,
      part: item.video.part,
      path: `${folder}/${file}`,
      label: `${activity}${item.showPart ? ` · ${item.partLabel}` : ""}`,
      captionLanguages: item.video.captionLanguages,
    };
  });

  return {
    fileName: `${safeName(courseName ?? "", ZIP_NAME_LENGTH, "Course")} - videos.zip`,
    videos,
    left: all - ready.length,
  };
}

// The course's name, as Kyron has it in the approved copy.
export function courseName(review: KyronCourseReview): string | null {
  return review.lessonFields.find((field) => field.label === "Name")?.value?.trim() || null;
}

function topicFolder(topic: VideoTopic): string {
  return `${topic.position !== null ? `${topic.position}. ` : ""}${topic.title}`;
}

function unique(name: string, taken: Set<string>): string {
  let candidate = name;

  for (let copy = 2; taken.has(candidate.toLowerCase()); copy += 1) {
    candidate = `${name} (${copy})`;
  }

  taken.add(candidate.toLowerCase());

  return candidate;
}

const RESERVED_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

// A file or folder name that Windows and macOS both accept: no characters
// they refuse, no trailing dots or spaces, not a reserved device name, cut at
// a word to `max` characters.
export function safeName(text: string, max: number, fallback: string): string {
  const cleaned = text
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s*:\s*/g, " - ")
    .replace(/[/\\|]/g, "-")
    .replace(/"/g, "'")
    .replace(/[<>?*]/g, "")
    .replace(/\s+/g, " ")
    .replace(/^[\s.]+|[\s.]+$/g, "");
  const name = cleaned.length > max ? cut(cleaned, max) : cleaned;

  if (!name) {
    return fallback;
  }

  return RESERVED_NAME.test(name) ? `_${name}` : name;
}

function cut(text: string, max: number): string {
  const room = text.slice(0, max - 1);
  const space = room.lastIndexOf(" ");
  const kept = (space >= max / 2 ? room.slice(0, space) : room).replace(/[\s.,;\-–—]+$/, "");

  return `${kept}…`;
}

// "840 KB", "12.9 MB", "1.2 GB" (as Windows and macOS Finder count them).
export function formatDownloadSize(bytes: number): string {
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;

  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }

  return `${value < 100 && unit > 0 ? Number(value.toFixed(1)) : Math.max(1, Math.round(value))} ${units[unit]}`;
}

// What the button's ZIP holds, said next to it.
export function zipContentsNote(plan: VideoZipPlan): string {
  const count = plan.videos.length;
  const captioned = plan.videos.filter((video) => video.captionLanguages.length > 0).length;
  const captions = captioned === 0 ? "" : captioned === count ? " with captions" : ` (${captioned} with captions)`;
  const left = plan.left > 0 ? ` ${plan.left} ${plan.left === 1 ? "other is" : "others are"} not rendered, so not in it.` : "";

  if (plan.left === 0) {
    return `${count === 1 ? "The video" : count === 2 ? "Both videos" : `All ${count} videos`}${captions}, in one ZIP by topic.`;
  }

  return `The ${count} rendered video${count === 1 ? "" : "s"}${captions}, in one ZIP by topic.${left}`;
}

// "Downloaded “Course - videos.zip” (8 videos, 52 MB).", the videos left
// without captions, and the videos rendered since (`now`, the page's list).
export function savedMessage(plan: VideoZipPlan, zip: VideoZip, now: VideoZipPlan): string {
  const missing = zip.withoutCaptions;
  const names = missing.map((label) => `“${label}”`).join(", ");
  const captions =
    missing.length === 0
      ? ""
      : missing.length === 1
        ? ` The captions of ${names} could not be downloaded, so the ZIP has that video without them.`
        : ` The captions of ${missing.length} videos (${names}) could not be downloaded, so the ZIP has those videos without them.`;

  const saved = new Set(plan.videos.map((video) => `${video.activityId}:${video.part}`));
  const since = now.videos.filter((video) => !saved.has(`${video.activityId}:${video.part}`)).length;
  const newer =
    since === 0
      ? ""
      : ` ${since} more video${since === 1 ? " is" : "s are"} rendered now; download again to include ${since === 1 ? "it" : "them"}.`;
  const count = `${plan.videos.length} video${plan.videos.length === 1 ? "" : "s"}`;

  return `Downloaded “${plan.fileName}” (${count}, ${formatDownloadSize(zip.blob.size)}).${captions}${newer}`;
}

// Why the download stopped, and at which video. Nothing is saved then.
export function stoppedMessage(plan: VideoZipPlan, progress: VideoDownloadProgress | null, error: unknown): string {
  const reason = error instanceof Error && error.message.trim() ? error.message.trim() : "Something went wrong.";
  const video = progress ? plan.videos[progress.video - 1] : undefined;
  const where = progress && video ? ` at video ${progress.video} of ${progress.videoCount} (“${video.label}”)` : "";

  return `The download stopped${where}: ${/[.!?]$/.test(reason) ? reason : `${reason}.`} Nothing was saved.`;
}

type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

export type DownloadOptions = {
  runId: string;
  render: number;
  plan: VideoZipPlan;
  signal?: AbortSignal;
  onProgress?: (progress: VideoDownloadProgress) => void;
  // For tests.
  fetcher?: Fetcher;
  pause?: (ms: number, signal?: AbortSignal) => Promise<void>;
  pieceBytes?: number;
};

// Downloads every video of the plan (and its captions) and returns the ZIP.
// A piece that fails is tried twice more; a video that still fails stops the
// download (VideoDownloadError, or the abort when `signal` aborts). Captions
// that still fail are left out, and named in `withoutCaptions`.
export async function downloadVideosZip({
  fetcher = (input, init) => fetch(input, init),
  onProgress,
  pause = abortablePause,
  pieceBytes = DOWNLOAD_PIECE_BYTES,
  plan,
  render,
  runId,
  signal,
}: DownloadOptions): Promise<VideoZip> {
  const output = new BlobParts();
  let zipError: Error | null = null;
  let ended = false;
  const zip = new Zip((error, chunk, final) => {
    if (error) {
      zipError = error;
      return;
    }

    output.push(chunk);
    ended ||= final;
  });
  const withoutCaptions: string[] = [];
  const tries = { fetcher, pause, signal };
  let bytes = 0;

  try {
    for (const [index, video] of plan.videos.entries()) {
      const report = (videoBytes: number, total: number | null) =>
        onProgress?.({
          video: index + 1,
          videoCount: plan.videos.length,
          bytes,
          fraction: (index + (total ? Math.min(1, videoBytes / total) : 0)) / plan.videos.length,
        });
      const entry = new ZipPassThrough(`${video.path}.mp4`);
      const url = renderedVideoUrl(runId, video.activityId, video.part, render);
      let start = 0;
      let total: number | null = null;

      zip.add(entry);
      report(0, null);

      while (total === null || start < total) {
        const piece = await withRetries(tries, () => fetchPiece(fetcher, url, start, start + pieceBytes - 1, total, signal));

        total = piece.total;
        start = piece.end + 1;
        bytes += piece.bytes.length;
        entry.push(piece.bytes, start >= total);
        report(start, total);
      }

      for (const language of video.captionLanguages) {
        try {
          const text = await withRetries(tries, () =>
            fetchCaptions(fetcher, renderedCaptionsUrl(runId, video.activityId, video.part, render, language), signal),
          );
          const captions = new ZipPassThrough(`${video.path}.${language}.vtt`);

          zip.add(captions);
          captions.push(strToU8(text), true);
        } catch (error) {
          if (isAbort(error, signal)) {
            throw error;
          }

          if (!withoutCaptions.includes(video.label)) {
            withoutCaptions.push(video.label);
          }
        }
      }

      throwIfZipFailed(zipError);
    }

    zip.end();
    throwIfZipFailed(zipError);

    if (!ended) {
      throw new VideoDownloadError("The ZIP could not be finished.", false);
    }

    return { blob: output.blob("application/zip"), withoutCaptions };
  } catch (error) {
    zip.terminate();
    throw error;
  }
}

function throwIfZipFailed(error: Error | null) {
  if (error) {
    throw new VideoDownloadError(`The ZIP could not be built (${error.message}).`, false);
  }
}

type Piece = { bytes: Uint8Array; end: number; total: number };

// Bytes start-end of a video (fewer at its end). The answer must start at
// `start`, stay within what was asked and agree on the video's size.
async function fetchPiece(
  fetcher: Fetcher,
  url: string,
  start: number,
  end: number,
  knownTotal: number | null,
  signal: AbortSignal | undefined,
): Promise<Piece> {
  const response = await send(fetcher, url, { headers: { Range: `bytes=${start}-${end}` } }, signal);

  if (response.status === 206) {
    const sent = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(response.headers.get("content-range") ?? "");
    const [from, to, total] = sent ? [Number(sent[1]), Number(sent[2]), Number(sent[3])] : [NaN, NaN, NaN];

    if (!sent || from !== start || to < from || to > end || to >= total || (knownTotal !== null && total !== knownTotal)) {
      await response.body?.cancel().catch(() => undefined);
      throw new VideoDownloadError("The app sent a different part of the video than the one asked for.", true);
    }

    const bytes = new Uint8Array(await readBody(response, signal));

    if (bytes.length !== to - from + 1) {
      throw new VideoDownloadError("Part of the video was cut short.", true);
    }

    return { bytes, end: to, total };
  }

  // A whole video in one answer is only right for its start.
  if (response.status === 200 && start === 0 && knownTotal === null) {
    const bytes = new Uint8Array(await readBody(response, signal));

    if (bytes.length === 0) {
      throw new VideoDownloadError("The app sent an empty video.", false);
    }

    return { bytes, end: bytes.length - 1, total: bytes.length };
  }

  if (response.status === 416) {
    await response.body?.cancel().catch(() => undefined);
    throw new VideoDownloadError("The video is shorter than the app said at first. Try again.", false);
  }

  throw await answerError(response, "The video could not be downloaded.");
}

async function fetchCaptions(fetcher: Fetcher, url: string, signal: AbortSignal | undefined): Promise<string> {
  const response = await send(fetcher, url, {}, signal);

  if (!response.ok) {
    throw await answerError(response, "The captions could not be downloaded.");
  }

  try {
    return await response.text();
  } catch (error) {
    throw dropped(error, signal);
  }
}

async function send(fetcher: Fetcher, url: string, init: RequestInit, signal: AbortSignal | undefined): Promise<Response> {
  try {
    return await fetcher(url, { ...init, cache: "no-store", credentials: "same-origin", signal });
  } catch (error) {
    throw dropped(error, signal);
  }
}

async function readBody(response: Response, signal: AbortSignal | undefined): Promise<ArrayBuffer> {
  try {
    return await response.arrayBuffer();
  } catch (error) {
    throw dropped(error, signal);
  }
}

// A request the network dropped can be tried again; a cancelled one stops.
function dropped(error: unknown, signal: AbortSignal | undefined): unknown {
  return isAbort(error, signal) ? error : new VideoDownloadError("The connection to the app dropped.", true);
}

// The app's own message and retry flag ({ error: { message, retryable } })
// when it sent them; otherwise (a gateway's page) busy or failing answers
// (408, 429, 5xx) are worth trying again.
async function answerError(response: Response, fallback: string): Promise<VideoDownloadError> {
  let message = fallback;
  let retryable = response.status === 408 || response.status === 429 || response.status >= 500;

  try {
    const body = (await response.json()) as { error?: { message?: unknown; retryable?: unknown } };

    if (typeof body.error?.message === "string" && body.error.message.trim()) {
      message = body.error.message.trim();
    }

    // A failure the app knows will not pass (say, Kyron's file is not an
    // MP4) is not tried again: trying reads Kyron again for nothing.
    if (typeof body.error?.retryable === "boolean") {
      retryable = body.error.retryable;
    }
  } catch {
    // Not the app's JSON (a gateway page): the fallback says enough.
  }

  return new VideoDownloadError(message, retryable);
}

async function withRetries<T>(
  { pause, signal }: { pause: (ms: number, signal?: AbortSignal) => Promise<void>; signal?: AbortSignal },
  attempt: () => Promise<T>,
): Promise<T> {
  for (let tried = 0; ; tried += 1) {
    try {
      return await attempt();
    } catch (error) {
      const delay = RETRY_DELAYS_MS[tried];

      // Cancelled: stop with the cancel, whatever the request ended with.
      if (signal?.aborted) {
        throw abortReason(signal);
      }

      if (isAbort(error) || !(error instanceof VideoDownloadError) || !error.retryable || delay === undefined) {
        throw error;
      }

      await pause(delay, signal);
    }
  }
}

export function isAbort(error: unknown, signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted) || (error instanceof Error && error.name === "AbortError");
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("The download was cancelled.", "AbortError");
}

function abortablePause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortReason(signal));
      return;
    }

    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortReason(signal!));
    };

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

// The ZIP's bytes, folded into Blobs every 32 MB, so the browser can keep
// them out of the page's memory (Chrome moves large Blobs to disk) and the
// chunks are not all held twice at the end.
class BlobParts {
  private parts: Blob[] = [];
  private pending: Uint8Array[] = [];
  private pendingBytes = 0;

  push(chunk: Uint8Array) {
    this.pending.push(chunk);
    this.pendingBytes += chunk.length;

    if (this.pendingBytes >= 32 * 1024 * 1024) {
      this.fold();
    }
  }

  blob(type: string): Blob {
    this.fold();

    return new Blob(this.parts, { type });
  }

  private fold() {
    if (this.pending.length > 0) {
      this.parts.push(new Blob(this.pending as BlobPart[]));
      this.pending = [];
      this.pendingBytes = 0;
    }
  }
}

// Saves the ZIP the way a link with `download` does. The address is kept a
// minute, long enough for every browser to start saving.
export function saveZip(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");

  link.href = url;
  link.download = fileName;
  link.rel = "noopener";
  link.style.display = "none";
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
