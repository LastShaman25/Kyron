import "server-only";

import { KyronMcpError } from "@/server/kyron-mcp/errors";
import { withKyronReader } from "@/server/kyron-mcp/service";
import { asRecord, readString } from "@/server/qa/evaluators/parsing";

import { readId, sceneRecords } from "./records";

export const MAX_PICTURE_BYTES = 10 * 1024 * 1024;
const PICTURE_TIMEOUT_MS = 20_000;
// Kyron's storage may answer a picture link with one redirect to the file.
const MAX_REDIRECTS = 3;

const PICTURE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export type PictureType = (typeof PICTURE_TYPES)[number];

// A picture shown on "Check content & scenes", as served to the browser.
export type ReviewPicture = { bytes: Uint8Array<ArrayBuffer>; contentType: PictureType };

// One scene's picture, for the person checking the course's content and
// scenes without opening Kyron. The activity is read again (read-only) for
// the scene's signed picture link, which is used once, here, to download the
// picture: it is never stored, logged, returned or put in an error message.
// Null when that activity has no such scene, or the scene has no picture.
export async function readScenePicture(activityId: number, sceneId: string): Promise<ReviewPicture | null> {
  const link = await withKyronReader(async (read) => {
    const activity = asRecord(await read("get_lesson_activity", { id: activityId }, { activityId, sceneId }));

    if (!activity || readId(activity.id) !== activityId) {
      throw new KyronMcpError("KYRON_INVALID_RESPONSE", "Kyron returned an unexpected response: not the activity asked for.");
    }

    const scene = sceneRecords(activity).get(sceneId);

    return (scene ? readString(scene, "scene_image_url")?.trim() : null) || null;
  }, "review.view");

  return link ? downloadPicture(link) : null;
}

// https only, a picture type only, and at most MAX_PICTURE_BYTES (by the
// declared length and while reading), within one timeout for the whole
// download.
async function downloadPicture(link: string): Promise<ReviewPicture> {
  const signal = AbortSignal.timeout(PICTURE_TIMEOUT_MS);
  const response = await fetchOverHttps(link, signal);

  if (!response.ok) {
    await discard(response);
    throw new KyronMcpError(
      "KYRON_MCP_UNAVAILABLE",
      `Kyron's picture could not be downloaded (HTTP ${response.status}).`,
      response.status === 429 || response.status >= 500,
    );
  }

  const declaredType = pictureType(response.headers.get("content-type"));

  if (!declaredType) {
    await discard(response);
    throw notAPicture();
  }

  if (Number(response.headers.get("content-length")) > MAX_PICTURE_BYTES) {
    await discard(response);
    throw tooLarge();
  }

  const bytes = await readAtMost(response, MAX_PICTURE_BYTES);
  // The bytes must be one of the picture types too, so a page or an SVG sent
  // under a picture's type is never served.
  const contentType = sniffedType(bytes);

  if (!contentType) {
    throw notAPicture();
  }

  return { bytes, contentType };
}

// Redirects are followed by hand, so every address on the way is https.
async function fetchOverHttps(link: string, signal: AbortSignal): Promise<Response> {
  let url = httpsUrl(link);

  for (let redirects = 0; ; redirects += 1) {
    let response: Response;

    try {
      response = await fetch(url, { redirect: "manual", signal });
    } catch {
      // The error itself is not kept: it could carry the signed link.
      throw new KyronMcpError("KYRON_MCP_UNAVAILABLE", "Kyron's picture could not be downloaded (network error or timeout).", true);
    }

    const location = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;

    if (!location) {
      return response;
    }

    await discard(response);

    if (redirects >= MAX_REDIRECTS) {
      throw new KyronMcpError("KYRON_INVALID_RESPONSE", "Kyron's picture link redirected too many times, so it was not downloaded.");
    }

    url = httpsUrl(location, url);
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
    throw new KyronMcpError("KYRON_INVALID_RESPONSE", "Kyron's picture link is not an https link, so it was not downloaded.");
  }

  return url;
}

async function readAtMost(response: Response, max: number): Promise<Uint8Array<ArrayBuffer>> {
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  if (!reader) {
    return new Uint8Array(0);
  }

  try {
    for (;;) {
      const chunk = await reader.read();

      if (chunk.done) {
        break;
      }

      total += chunk.value.byteLength;

      if (total > max) {
        await reader.cancel().catch(() => undefined);
        throw tooLarge();
      }

      chunks.push(chunk.value);
    }
  } catch (error) {
    if (error instanceof KyronMcpError) {
      throw error;
    }

    throw new KyronMcpError("KYRON_MCP_UNAVAILABLE", "Kyron's picture could not be downloaded (network error or timeout).", true);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return bytes;
}

// "image/png; charset=binary" → "image/png"; null for any other type.
function pictureType(header: string | null): PictureType | null {
  const type = header?.split(";")[0]?.trim().toLowerCase() ?? "";

  return (PICTURE_TYPES as readonly string[]).includes(type) ? (type as PictureType) : null;
}

// The picture type the bytes start with: PNG, JPEG, GIF or WebP signatures.
function sniffedType(bytes: Uint8Array): PictureType | null {
  const startsWith = (signature: number[], offset = 0) =>
    bytes.length >= offset + signature.length && signature.every((byte, index) => bytes[offset + index] === byte);

  if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return "image/png";
  }

  if (startsWith([0xff, 0xd8, 0xff])) {
    return "image/jpeg";
  }

  if (startsWith([0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || startsWith([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])) {
    return "image/gif";
  }

  if (startsWith([0x52, 0x49, 0x46, 0x46]) && startsWith([0x57, 0x45, 0x42, 0x50], 8)) {
    return "image/webp";
  }

  return null;
}

async function discard(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

function notAPicture(): KyronMcpError {
  return new KyronMcpError("KYRON_INVALID_RESPONSE", "Kyron's picture is not a PNG, JPEG, WebP or GIF image, so it is not shown.");
}

function tooLarge(): KyronMcpError {
  return new KyronMcpError("KYRON_INVALID_RESPONSE", "Kyron's picture is larger than 10 MB, so it is not shown.");
}
