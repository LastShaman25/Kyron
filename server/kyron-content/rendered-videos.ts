import "server-only";

import { NARRATED_VIDEO_PARTS, type NarratedVideoPart } from "@/lib/rendered-videos";
import { KyronMcpError } from "@/server/kyron-mcp/errors";
import { withKyronReader } from "@/server/kyron-mcp/service";
import { asRecord, readString } from "@/server/qa/evaluators/parsing";
import type { QaRenderedVideoStatus } from "@/types/api";

import { readId } from "./records";
import { createSceneLinkCache } from "./scene-link-cache";
import {
  isCaptionLanguage,
  looksLikeMp4,
  looksLikeWebVtt,
  matchesRequest,
  parseContentRange,
  parseRangeHeader,
  type RequestedRange,
  type SentRange,
  upstreamRangeHeader,
  VIDEO_CHUNK_BYTES,
} from "./video-range";

// The rendered videos of an approved course, played on its page without
// opening Kyron. Each activity is read from Kyron (read-only) for its video
// parts' states and signed links. The links are used here to download the
// video and its captions: they are never stored, logged, returned or put in an
// error message, and kept only in this server's memory.

// One narrated video part as Kyron has it: its state, its signed video link
// and its caption links by language.
type RenderedPart = {
  status: QaRenderedVideoStatus;
  video: string | null;
  captions: ReadonlyMap<string, string>;
};

// One activity's rendered videos, from one read.
export type RenderedActivity = {
  readAt: number;
  // Kyron's length of the activity's video (lectures), in seconds.
  durationSeconds: number | null;
  parts: ReadonlyMap<NarratedVideoPart, RenderedPart>;
};

// Kyron's links last an hour from the read (Dec 2026), so a read is kept for
// 20 minutes: a video plays from one read. The list of videos says what
// Kyron has now, so it reads again once a kept read is a minute old; so does
// a download that a kept read cannot serve, at most once a minute.
const LINK_TTL_MS = 20 * 60_000;
const STATE_MAX_AGE_MS = 60_000;
// A list reads every activity of the course in one session, which can take a
// while when Kyron asks it to wait: another request shares that read this
// long. Below the route's time limit.
const PENDING_READ_MAX_MS = 120_000;
// Until Kyron's storage answers (the video's bytes may take longer).
const ANSWER_TIMEOUT_MS = 20_000;
const CAPTIONS_TIMEOUT_MS = 20_000;
const MAX_CAPTION_BYTES = 1024 * 1024;
// Kyron's storage may answer a link with a redirect to the file.
const MAX_REDIRECTS = 3;

const renderedActivities = createSceneLinkCache<RenderedActivity>({
  pendingMaxMs: PENDING_READ_MAX_MS,
  ttlMs: LINK_TTL_MS,
});

// What a kept read must be newer than: the time the run's latest render was
// recorded as over, so a read of an earlier render's links is not used for it.
export type ReadOptions = { notBefore?: number | null };

// Forgets every kept read (for tests).
export function forgetRenderedVideoLinks(): void {
  renderedActivities.clear();
  refreshing.clear();
}

// Kyron has no rendered video (or no captions in that language) for this part.
export class RenderedVideoMissingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RenderedVideoMissingError";
  }
}

// A download Kyron's storage refused (4xx other than 429), for example a kept
// signed link that has expired since it was read.
class RefusedLinkError extends KyronMcpError {}

// What the video route answers: the status, headers and, for a GET of a
// range, exactly the bytes its headers announce.
export type VideoAnswer = {
  status: 200 | 206 | 416;
  headers: Record<string, string>;
  body: ReadableStream<Uint8Array> | null;
};

const VIDEO_HEADERS = {
  "Content-Type": "video/mp4",
  "Accept-Ranges": "bytes",
  "Cache-Control": "private, max-age=600",
  "Content-Disposition": "inline",
  "X-Content-Type-Options": "nosniff",
} as const;

// The activities' rendered videos as Kyron has them now (a read at most a
// minute old, and newer than notBefore), by activity id. Activities not read
// yet are read together, one call each. A kept read that is too old stays in
// use for playing until its replacement is read: a refresh that fails leaves
// the videos playing.
export async function readRenderedActivities(
  activityIds: number[],
  { notBefore = null }: ReadOptions = {},
): Promise<Map<number, RenderedActivity>> {
  const ids = [...new Set(activityIds)];
  const found = new Map<number, RenderedActivity>();
  const again: number[] = [];
  const firstRead = await Promise.all(requestReads(ids).map(async ({ entry, id }) => ({ activity: await entry.links, entry, id })));

  for (const { activity, entry, id } of firstRead) {
    if (entry.reused && (Date.now() - activity.readAt > STATE_MAX_AGE_MS || readBefore(activity, notBefore))) {
      again.push(id);
    } else {
      found.set(id, activity);
    }
  }

  const refreshed = await Promise.all(refreshReads(again).map(async ({ id, read }) => ({ activity: await read, id })));

  for (const { activity, id } of refreshed) {
    found.set(id, activity);
  }

  return new Map(ids.flatMap((id) => (found.has(id) ? [[id, found.get(id) as RenderedActivity] as const] : [])));
}

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void };

function defer<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((resolveWith, rejectWith) => {
    resolve = resolveWith;
    reject = rejectWith;
  });

  return { promise, resolve, reject };
}

// Reads the activities in one Kyron session. Each activity's read settles as
// soon as its own call returns, so a video plays without waiting for the
// rest of the course; when the session fails, those not read yet fail with it.
function readInOneSession(ids: number[], onRead?: (id: number, activity: RenderedActivity) => void) {
  const reads = new Map(ids.map((id) => [id, defer<RenderedActivity>()]));

  readActivities(ids, (id, activity) => {
    onRead?.(id, activity);
    reads.get(id)?.resolve(activity);
  }).then(
    () => reads.forEach((read) => read.reject(new KyronMcpError("KYRON_INVALID_RESPONSE", "Kyron did not return the activity asked for."))),
    (error: unknown) => reads.forEach((read) => read.reject(error)),
  );

  return new Map([...reads].map(([id, read]) => [id, read.promise]));
}

// Each activity's kept read, or a new one; the new ones share one Kyron
// session, started once every activity has asked.
function requestReads(ids: number[]) {
  const toRead: number[] = [];
  const reads = new Map<number, Deferred<RenderedActivity>>();
  const reader = (id: number) => () => {
    if (toRead.length === 0) {
      queueMicrotask(() => {
        const session = readInOneSession([...toRead]);

        for (const [readId, read] of reads) {
          session.get(readId)?.then(read.resolve, read.reject);
        }
      });
    }

    const read = defer<RenderedActivity>();

    toRead.push(id);
    reads.set(id, read);

    return read.promise;
  };

  return ids.map((id) => ({ id, entry: renderedActivities.links(id, reader(id)) }));
}

// Reads of kept activities the list found too old, in one session (shared by
// requests at the same time). Each replaces the kept read once it is read;
// until then the kept one stays in use for playing.
const refreshing = new Map<number, Promise<RenderedActivity>>();

function refreshReads(ids: number[]): Array<{ id: number; read: Promise<RenderedActivity> }> {
  const missing = ids.filter((id) => !refreshing.has(id));

  if (missing.length > 0) {
    const session = readInOneSession(missing, (id, activity) => renderedActivities.put(id, activity));

    for (const [id, read] of session) {
      const done = () => {
        if (refreshing.get(id) === read) {
          refreshing.delete(id);
        }
      };

      refreshing.set(id, read);
      read.then(done, done);
    }
  }

  return ids.map((id) => ({ id, read: refreshing.get(id) as Promise<RenderedActivity> }));
}

// Reads each activity in turn, telling onRead as each one is read.
async function readActivities(
  ids: number[],
  onRead?: (id: number, activity: RenderedActivity) => void,
): Promise<Map<number, RenderedActivity>> {
  return withKyronReader(async (read) => {
    const activities = new Map<number, RenderedActivity>();

    for (const id of ids) {
      const record = asRecord(await read("get_lesson_activity", { id }, { activityId: id }));

      if (!record || readId(record.id) !== id) {
        throw new KyronMcpError("KYRON_INVALID_RESPONSE", "Kyron returned an unexpected response: not the activity asked for.");
      }

      const activity = parseRenderedActivity(record);

      activities.set(id, activity);
      onRead?.(id, activity);
    }

    return activities;
  }, "review.video");
}

// An activity record's narrated video parts: each one's state and links.
// Only https links are kept.
export function parseRenderedActivity(record: Record<string, unknown>, readAt = Date.now()): RenderedActivity {
  const parts = new Map<NarratedVideoPart, RenderedPart>();

  for (const part of NARRATED_VIDEO_PARTS) {
    const value = asRecord(record[part]);

    if (!value) {
      continue;
    }

    const video = httpsLink(readString(value, "video_url"));
    const captions = new Map<string, string>();

    for (const [language, link] of Object.entries(asRecord(value.subtitle_tracks) ?? {})) {
      const https = typeof link === "string" ? httpsLink(link) : null;

      if (isCaptionLanguage(language) && https) {
        captions.set(language, https);
      }
    }

    parts.set(part, { status: videoState(readString(value, "video_status"), video !== null), video, captions });
  }

  const duration = record.video_duration;

  return {
    readAt,
    durationSeconds: typeof duration === "number" && Number.isFinite(duration) && duration > 0 ? duration : null,
    parts,
  };
}

// Kyron's video_status: "ok" once rendered, an error word when it failed,
// another word while it renders, nothing before any render.
function videoState(status: string | null, hasVideo: boolean): QaRenderedVideoStatus {
  const value = status?.trim() ?? "";

  if (/fail|error/i.test(value)) {
    return "failed";
  }

  if (value === "" || value === "ok") {
    return hasVideo ? "ready" : "missing";
  }

  return "rendering";
}

function httpsLink(value: string | null): string | null {
  const link = value?.trim() ?? "";

  return link.toLowerCase().startsWith("https://") ? link : null;
}

function readBefore(activity: RenderedActivity, notBefore: number | null): boolean {
  return notBefore !== null && activity.readAt < notBefore;
}

// A range of the part's video, for the browser's player: at most
// VIDEO_CHUNK_BYTES of what it asked for (a 206 with exactly those bytes), a
// 416 for a range outside the file, or (head) the file's size and type. A
// request without a Range header (a download) gets the whole file, as a 200.
// The video is checked to be an MP4.
export async function openRenderedVideo(
  activityId: number,
  part: NarratedVideoPart,
  rangeHeader: string | null,
  { head = false, notBefore = null, signal }: ReadOptions & { head?: boolean; signal?: AbortSignal } = {},
): Promise<VideoAnswer> {
  if (!head && (rangeHeader === null || rangeHeader.trim() === "")) {
    return openWholeVideo(activityId, part, { notBefore, signal });
  }

  const range: RequestedRange | null = head ? { start: 0, end: 0 } : parseRangeHeader(rangeHeader);

  if (!range) {
    return { status: 416, headers: { "Cache-Control": "no-store" }, body: null };
  }

  const upstream = await withPartLink(
    activityId,
    part,
    "video",
    (link) => downloadOverHttps(link, { range: upstreamRangeHeader(range), signal }),
    notBefore,
  );

  if (upstream.status === 416) {
    await discard(upstream);

    const refused = parseContentRange(upstream.headers.get("content-range"));

    return {
      status: 416,
      headers: { "Cache-Control": "no-store", ...(refused && !("start" in refused) ? { "Content-Range": `bytes */${refused.total}` } : {}) },
      body: null,
    };
  }

  const sent = sentRange(range, upstream);

  if (!sent) {
    await discard(upstream);
    throw new KyronMcpError("KYRON_INVALID_RESPONSE", "Kyron's storage did not send the part of the video asked for.", true);
  }

  if (!isMp4Type(upstream.headers.get("content-type"))) {
    await discard(upstream);
    throw notAVideo();
  }

  const length = sent.end - sent.start + 1;

  if (head) {
    await discard(upstream);

    return { status: 200, headers: { ...VIDEO_HEADERS, "Content-Length": String(sent.total) }, body: null };
  }

  return {
    status: 206,
    headers: {
      ...VIDEO_HEADERS,
      "Content-Length": String(length),
      "Content-Range": `bytes ${sent.start}-${sent.end}/${sent.total}`,
    },
    body: await mp4Body(upstream, sent.start, length),
  };
}

// The whole video in one answer, for a download (the browser's Download or
// Save Video), which asks without a Range header.
async function openWholeVideo(
  activityId: number,
  part: NarratedVideoPart,
  { notBefore, signal }: { notBefore: number | null; signal?: AbortSignal },
): Promise<VideoAnswer> {
  const upstream = await withPartLink(activityId, part, "video", (link) => downloadOverHttps(link, { signal }), notBefore);
  const total = Number(upstream.headers.get("content-length"));

  if (upstream.status !== 200 || !Number.isSafeInteger(total) || total <= 0) {
    await discard(upstream);
    throw new KyronMcpError("KYRON_INVALID_RESPONSE", "Kyron's storage did not send the whole video.", true);
  }

  if (!isMp4Type(upstream.headers.get("content-type"))) {
    await discard(upstream);
    throw notAVideo();
  }

  return {
    status: 200,
    headers: { ...VIDEO_HEADERS, "Content-Length": String(total) },
    body: await mp4Body(upstream, 0, total),
  };
}

// Exactly `length` bytes of the answer, which starts at byte `start` of the
// file. The start of the file must be an MP4's; Safari's first two bytes are
// too few to tell.
async function mp4Body(upstream: Response, start: number, length: number): Promise<ReadableStream<Uint8Array>> {
  const reader = upstream.body?.getReader();

  if (!reader) {
    throw videoStopped();
  }

  const prefix = start === 0 && length >= 8 ? await readPrefix(reader, 8) : null;

  if (prefix && !looksLikeMp4(prefix)) {
    await reader.cancel().catch(() => undefined);
    throw notAVideo();
  }

  return exactBody(reader, length, prefix);
}

// The bytes Kyron's storage sent: its partial answer when it matches what
// was asked, or (a storage that ignored the range) the start of the whole file.
function sentRange(range: RequestedRange, upstream: Response): SentRange | null {
  if (upstream.status === 206) {
    const sent = parseContentRange(upstream.headers.get("content-range"));

    return sent && "start" in sent && matchesRequest(range, sent) ? sent : null;
  }

  const total = Number(upstream.headers.get("content-length"));

  if (upstream.status !== 200 || "suffix" in range || range.start !== 0 || !Number.isSafeInteger(total) || total <= 0) {
    return null;
  }

  const end = Math.min(total, VIDEO_CHUNK_BYTES, range.end === null ? total : range.end + 1) - 1;

  return { start: 0, end, total };
}

function isMp4Type(header: string | null): boolean {
  return header?.split(";")[0]?.trim().toLowerCase() === "video/mp4";
}

// The part's captions in one language, as WebVTT text of at most 1 MB.
export async function readRenderedCaptions(
  activityId: number,
  part: NarratedVideoPart,
  language: string,
  { notBefore = null, signal }: ReadOptions & { signal?: AbortSignal } = {},
): Promise<string> {
  const response = await withPartLink(
    activityId,
    part,
    `captions:${language}`,
    // Each download, not only its answer, has one timeout; a Kyron read
    // before it does not use that time up.
    (link) => downloadOverHttps(link, { signal: AbortSignal.any([AbortSignal.timeout(CAPTIONS_TIMEOUT_MS), ...(signal ? [signal] : [])]) }),
    notBefore,
  );

  if (response.status !== 200) {
    await discard(response);
    throw notCaptions();
  }

  if (Number(response.headers.get("content-length")) > MAX_CAPTION_BYTES) {
    await discard(response);
    throw notCaptions();
  }

  const text = new TextDecoder().decode(await readAtMost(response, MAX_CAPTION_BYTES));

  if (!looksLikeWebVtt(text)) {
    throw notCaptions();
  }

  return text;
}

// Runs a download with the part's link. A kept read from before notBefore
// is read again first. When a kept read cannot serve it (Kyron's storage
// refused the link, which may have expired, or the read has no such video or
// captions), Kyron is read again and the download tried once more, but only
// once that read is a minute old: asking for something Kyron does not have
// cannot make each request read Kyron.
async function withPartLink<T>(
  activityId: number,
  part: NarratedVideoPart,
  what: "video" | `captions:${string}`,
  download: (link: string) => Promise<T>,
  notBefore: number | null,
): Promise<T> {
  const linkOf = (activity: RenderedActivity) => {
    const found = activity.parts.get(part);
    const link = what === "video" ? found?.video : found?.captions.get(what.slice("captions:".length));

    if (!link) {
      throw new RenderedVideoMissingError(
        what === "video" ? "Kyron has no rendered video for this part." : "Kyron has no captions in this language for this video.",
      );
    }

    return link;
  };
  let kept = renderedActivities.links(activityId, () => readOne(activityId));
  let activity = await kept.links;

  if (kept.reused && readBefore(activity, notBefore)) {
    renderedActivities.forget(activityId, kept.links);
    kept = renderedActivities.links(activityId, () => readOne(activityId));
    activity = await kept.links;
  }

  if (!kept.reused) {
    return download(linkOf(activity));
  }

  try {
    return await download(linkOf(activity));
  } catch (error) {
    const readAgain =
      (error instanceof RefusedLinkError || error instanceof RenderedVideoMissingError) &&
      Date.now() - activity.readAt > STATE_MAX_AGE_MS;

    if (!readAgain) {
      throw error;
    }
  }

  renderedActivities.forget(activityId, kept.links);

  return download(linkOf(await renderedActivities.links(activityId, () => readOne(activityId)).links));
}

async function readOne(activityId: number): Promise<RenderedActivity> {
  const activity = (await readActivities([activityId])).get(activityId);

  if (!activity) {
    throw new KyronMcpError("KYRON_INVALID_RESPONSE", "Kyron did not return the activity asked for.");
  }

  return activity;
}

// A download from Kyron's storage over https, following redirects by hand
// (each must be https too). Its answer must come within ANSWER_TIMEOUT_MS;
// its bytes may take longer (signal stops them). Errors never carry the link.
async function downloadOverHttps(
  link: string,
  { range, signal }: { range?: string; signal?: AbortSignal },
): Promise<Response> {
  const timer = new AbortController();
  const timeout = setTimeout(() => timer.abort(), ANSWER_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timer.signal]) : timer.signal;
  let url = httpsUrl(link);

  try {
    for (let redirects = 0; ; redirects += 1) {
      let response: Response;

      try {
        response = await fetch(url, {
          headers: range ? { Range: range } : undefined,
          redirect: "manual",
          signal: combined,
        });
      } catch {
        // The error itself is not kept: it could carry the signed link.
        throw new KyronMcpError("KYRON_MCP_UNAVAILABLE", "Kyron's video could not be downloaded (network error or timeout).", true);
      }

      const location = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;

      if (!location) {
        if (response.status >= 400 && response.status !== 416) {
          await discard(response);

          const message = `Kyron's video could not be downloaded (HTTP ${response.status}).`;
          const retryable = response.status === 429 || response.status >= 500;

          throw retryable
            ? new KyronMcpError("KYRON_MCP_UNAVAILABLE", message, true)
            : new RefusedLinkError("KYRON_MCP_UNAVAILABLE", message);
        }

        return response;
      }

      await discard(response);

      if (redirects >= MAX_REDIRECTS) {
        throw new KyronMcpError("KYRON_INVALID_RESPONSE", "Kyron's video link redirected too many times, so it was not downloaded.");
      }

      url = httpsUrl(location, url);
    }
  } finally {
    // The answer came (or failed): its bytes may take longer.
    clearTimeout(timeout);
  }
}

function httpsUrl(value: string, base?: URL): URL {
  let url: URL | null = null;

  try {
    url = new URL(value, base);
  } catch {
    // The parse error repeats the link, so it is not kept.
  }

  if (url?.protocol !== "https:") {
    throw new KyronMcpError("KYRON_INVALID_RESPONSE", "Kyron's video link is not an https link, so it was not downloaded.");
  }

  return url;
}

// Reads at least `count` bytes (fewer only when the file ends), as one array.
async function readPrefix(reader: ReadableStreamDefaultReader<Uint8Array>, count: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (total < count) {
    let chunk: ReadableStreamReadResult<Uint8Array>;

    try {
      chunk = await reader.read();
    } catch {
      throw videoStopped();
    }

    if (chunk.done) {
      break;
    }

    chunks.push(chunk.value);
    total += chunk.value.byteLength;
  }

  return concat(chunks, total);
}

// Exactly `length` bytes: the prefix already read, then the rest of the
// answer. A longer answer is cut; a shorter one ends the stream with an error.
function exactBody(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  length: number,
  prefix: Uint8Array | null,
): ReadableStream<Uint8Array> {
  let sent = 0;
  let pending = prefix;

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      let value: Uint8Array;

      if (pending) {
        value = pending;
        pending = null;
      } else {
        let chunk: ReadableStreamReadResult<Uint8Array>;

        try {
          chunk = await reader.read();
        } catch {
          controller.error(videoStopped());

          return;
        }

        if (chunk.done) {
          if (sent < length) {
            controller.error(videoStopped());
          } else {
            controller.close();
          }

          return;
        }

        value = chunk.value;
      }

      const part = sent + value.byteLength > length ? value.subarray(0, length - sent) : value;

      if (part.byteLength > 0) {
        controller.enqueue(part);
        sent += part.byteLength;
      }

      if (sent >= length) {
        controller.close();
        await reader.cancel().catch(() => undefined);
      }
    },
    async cancel() {
      await reader.cancel().catch(() => undefined);
    },
  });
}

async function readAtMost(response: Response, max: number): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  if (!reader) {
    return new Uint8Array(0);
  }

  for (;;) {
    let chunk: ReadableStreamReadResult<Uint8Array>;

    try {
      chunk = await reader.read();
    } catch {
      throw new KyronMcpError("KYRON_MCP_UNAVAILABLE", "Kyron's captions could not be downloaded (network error or timeout).", true);
    }

    if (chunk.done) {
      break;
    }

    total += chunk.value.byteLength;

    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw notCaptions();
    }

    chunks.push(chunk.value);
  }

  return concat(chunks, total);
}

function concat(chunks: Uint8Array[], total: number): Uint8Array {
  const bytes = new Uint8Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return bytes;
}

async function discard(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

function notAVideo(): KyronMcpError {
  return new KyronMcpError("KYRON_INVALID_RESPONSE", "Kyron's video is not an MP4 file, so it is not played.");
}

function notCaptions(): KyronMcpError {
  return new KyronMcpError("KYRON_INVALID_RESPONSE", "Kyron's captions are not a WebVTT file of at most 1 MB, so they are not shown.");
}

function videoStopped(): KyronMcpError {
  return new KyronMcpError("KYRON_MCP_UNAVAILABLE", "The video download from Kyron stopped before it finished.", true);
}
