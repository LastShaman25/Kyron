import { describe, expect, it } from "vitest";

import {
  isCaptionLanguage,
  looksLikeMp4,
  looksLikeWebVtt,
  matchesRequest,
  parseContentRange,
  parseRangeHeader,
  upstreamRangeHeader,
  VIDEO_CHUNK_BYTES,
} from "@/server/kyron-content/video-range";

describe("the browser's Range header", () => {
  it("reads one range in each form a player sends", () => {
    expect(parseRangeHeader(null)).toEqual({ start: 0, end: null });
    expect(parseRangeHeader("")).toEqual({ start: 0, end: null });
    expect(parseRangeHeader("bytes=0-")).toEqual({ start: 0, end: null });
    expect(parseRangeHeader("bytes=0-1")).toEqual({ start: 0, end: 1 });
    expect(parseRangeHeader("bytes=1000-1999")).toEqual({ start: 1000, end: 1999 });
    expect(parseRangeHeader(" bytes = 5 - ")).toEqual({ start: 5, end: null });
    expect(parseRangeHeader("bytes=-500")).toEqual({ suffix: 500 });
  });

  it("refuses several ranges, other units and ranges that make no sense", () => {
    for (const header of ["bytes=0-1,5-9", "items=0-1", "bytes=-", "bytes=9-1", "bytes=-0", "bytes=a-b", "bytes=99999999999999999999-"]) {
      expect(parseRangeHeader(header)).toBeNull();
    }
  });
});

describe("what is asked of Kyron's storage", () => {
  it("caps each answer, and keeps Safari's two-byte probe exact", () => {
    expect(upstreamRangeHeader({ start: 0, end: null })).toBe(`bytes=0-${VIDEO_CHUNK_BYTES - 1}`);
    expect(upstreamRangeHeader({ start: 0, end: 1 })).toBe("bytes=0-1");
    expect(upstreamRangeHeader({ start: 100, end: 100 + 2 * VIDEO_CHUNK_BYTES })).toBe(`bytes=100-${100 + VIDEO_CHUNK_BYTES - 1}`);
    expect(upstreamRangeHeader({ start: 0, end: null }, 10)).toBe("bytes=0-9");
    expect(upstreamRangeHeader({ suffix: 500 })).toBe("bytes=-500");
    expect(upstreamRangeHeader({ suffix: 500 }, 100)).toBe("bytes=-100");
  });
});

describe("Kyron's Content-Range", () => {
  it("reads a sent range or a refused one, and nothing else", () => {
    expect(parseContentRange("bytes 0-1/1234")).toEqual({ start: 0, end: 1, total: 1234 });
    expect(parseContentRange("bytes */1234")).toEqual({ total: 1234 });
    expect(parseContentRange("bytes 5-1/1234")).toBeNull();
    expect(parseContentRange("bytes 0-1234/1234")).toBeNull();
    expect(parseContentRange("bytes 0-1/*")).toBeNull();
    expect(parseContentRange(null)).toBeNull();
  });

  it("must match what was asked: the same start, no more than asked or the cap", () => {
    expect(matchesRequest({ start: 0, end: null }, { start: 0, end: 99, total: 1000 }, 100)).toBe(true);
    expect(matchesRequest({ start: 0, end: null }, { start: 0, end: 100, total: 1000 }, 100)).toBe(false);
    expect(matchesRequest({ start: 10, end: 20 }, { start: 10, end: 15, total: 1000 })).toBe(true);
    expect(matchesRequest({ start: 10, end: 20 }, { start: 11, end: 15, total: 1000 })).toBe(false);
    expect(matchesRequest({ start: 10, end: 20 }, { start: 10, end: 21, total: 1000 })).toBe(false);
    expect(matchesRequest({ suffix: 10 }, { start: 990, end: 999, total: 1000 })).toBe(true);
    expect(matchesRequest({ suffix: 10 }, { start: 980, end: 989, total: 1000 })).toBe(false);
  });
});

describe("file checks", () => {
  it("knows an MP4 by its ftyp box", () => {
    expect(looksLikeMp4(new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73]))).toBe(true);
    expect(looksLikeMp4(new TextEncoder().encode("<html><body>"))).toBe(false);
    expect(looksLikeMp4(new Uint8Array([0, 0]))).toBe(false);
  });

  it("knows WebVTT captions by their first line", () => {
    expect(looksLikeWebVtt("WEBVTT\n\n00:00.000 --> 00:01.000\nHi")).toBe(true);
    expect(looksLikeWebVtt("﻿WEBVTT - Kyron\r\n")).toBe(true);
    expect(looksLikeWebVtt("WEBVTT")).toBe(true);
    expect(looksLikeWebVtt("WEBVTTX")).toBe(false);
    expect(looksLikeWebVtt("<?xml version")).toBe(false);
  });

  it("takes caption languages as Kyron names them", () => {
    expect(isCaptionLanguage("en")).toBe(true);
    expect(isCaptionLanguage("pt-BR")).toBe(true);
    expect(isCaptionLanguage("EN")).toBe(false);
    expect(isCaptionLanguage("en/../x")).toBe(false);
    expect(isCaptionLanguage(null)).toBe(false);
  });
});
