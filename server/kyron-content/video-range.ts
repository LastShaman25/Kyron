// Byte ranges for playing a rendered video through the app: the browser asks
// for a range, the app asks Kyron's storage for at most CHUNK_BYTES of it and
// answers with exactly what it got (a 206), so every request stays short and
// the browser asks again for the rest. Pure, so it can be tested on its own.

// Each answer carries at most this much of the video.
export const VIDEO_CHUNK_BYTES = 8 * 1024 * 1024;

// A range the browser asked for: from start (to end, when given), or the last
// `suffix` bytes. No Range header reads as from the start; the video route
// answers such a request (a download) with the whole file instead.
export type RequestedRange = { start: number; end: number | null } | { suffix: number };

// Content-Range of a partial answer: the bytes sent and the file's size.
export type SentRange = { start: number; end: number; total: number };

const SINGLE_RANGE = /^bytes=(\d*)-(\d*)$/;

// One byte range, as browsers send for media; null when the header asks for
// several ranges, another unit, or nothing that makes sense.
export function parseRangeHeader(header: string | null): RequestedRange | null {
  if (header === null || header.trim() === "") {
    return { start: 0, end: null };
  }

  const match = SINGLE_RANGE.exec(header.trim().replace(/\s+/g, ""));

  if (!match || (match[1] === "" && match[2] === "")) {
    return null;
  }

  const first = match[1] === "" ? null : Number(match[1]);
  const last = match[2] === "" ? null : Number(match[2]);

  if ((first !== null && !Number.isSafeInteger(first)) || (last !== null && !Number.isSafeInteger(last))) {
    return null;
  }

  if (first === null) {
    return last !== null && last > 0 ? { suffix: last } : null;
  }

  if (last !== null && last < first) {
    return null;
  }

  return { start: first, end: last };
}

// The Range header for Kyron's storage: what the browser asked for, at most
// `chunk` bytes of it. Safari's first probe (bytes=0-1) stays exactly that.
export function upstreamRangeHeader(range: RequestedRange, chunk = VIDEO_CHUNK_BYTES): string {
  if ("suffix" in range) {
    return `bytes=-${Math.min(range.suffix, chunk)}`;
  }

  const capped = range.start + chunk - 1;

  return `bytes=${range.start}-${range.end === null ? capped : Math.min(range.end, capped)}`;
}

// "bytes 0-1/1234" → the range sent and the size; "bytes */1234" → the size
// only (a refused range). Null for anything else.
export function parseContentRange(header: string | null): SentRange | { total: number } | null {
  const value = header?.trim() ?? "";
  const sent = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(value);

  if (sent) {
    const [start, end, total] = [Number(sent[1]), Number(sent[2]), Number(sent[3])];

    return [start, end, total].every(Number.isSafeInteger) && start <= end && end < total ? { start, end, total } : null;
  }

  const refused = /^bytes \*\/(\d+)$/.exec(value);

  return refused && Number.isSafeInteger(Number(refused[1])) ? { total: Number(refused[1]) } : null;
}

// Whether the bytes Kyron's storage sent are the ones asked for: the same
// start (or, for a suffix, the end of the file), no more than asked.
export function matchesRequest(range: RequestedRange, sent: SentRange, chunk = VIDEO_CHUNK_BYTES): boolean {
  const length = sent.end - sent.start + 1;

  if (length > chunk) {
    return false;
  }

  if ("suffix" in range) {
    return sent.end === sent.total - 1;
  }

  return sent.start === range.start && (range.end === null || sent.end <= range.end);
}

// An MP4 file starts with its "ftyp" box: four bytes of size, then "ftyp".
export function looksLikeMp4(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70;
}

// The caption file Kyron renders: WebVTT, which starts with "WEBVTT" (after
// an optional byte order mark) followed by a space, tab or line end.
export function looksLikeWebVtt(text: string): boolean {
  return /^﻿?WEBVTT(?:[ \t]|\r?\n|\r|$)/.test(text);
}

// A caption language as Kyron names it ("en", "pt-BR").
export function isCaptionLanguage(value: string | null): value is string {
  return value !== null && /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/.test(value);
}
