import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LessonPacket, StoredQaRun } from "@/server/qa/types";
import type { KyronCourseReview, KyronReviewScene, QaLesson, QaRenderOutcome, QaRubricPack } from "@/types/api";

const mocks = vi.hoisted(() => ({
  // Kyron's activity records by id, as get_lesson_activity returns them.
  activities: {} as Record<number, unknown>,
  reads: [] as Array<{ name: string; args: Record<string, unknown>; detail: unknown; purpose: unknown }>,
  sessions: 0,
  // Reads of these activities wait for their promise; readError fails every read.
  gates: {} as Record<number, Promise<void>>,
  readError: null as Error | null,
  user: { id: "owner-1", name: "Tester", email: "t@example.com", role: "admin" } as {
    id: string;
    name: string;
    email: string;
    role: "admin" | "developer" | "user";
  },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/server/logging/writer", () => ({ logEvent: vi.fn(), recordLlmUsage: vi.fn() }));
vi.mock("@/server/qa/repository", async () =>
  (await import("./helpers/in-memory-qa-repository")).createInMemoryQaRepository(),
);
vi.mock("@/server/drafts/workspaces/repository", () => ({
  getDraftWorkspaceById: vi.fn(),
  findWorkspaceOwnerByKyronDraftId: vi.fn(),
  updateDraftWorkspace: vi.fn(),
}));
vi.mock("@/server/qa/workspace-references", () => ({ loadWorkspaceReferences: vi.fn(async () => []) }));
vi.mock("@/server/production/service", () => ({
  courseBudgetProblem: async () => null,
  ensureProductionJob: async () => undefined,
}));
vi.mock("@/server/qa/defects", () => ({ recordDefect: vi.fn() }));
vi.mock("@/server/kyron-mcp/service", () => ({
  withKyronReader: async (
    run: (read: (name: string, args: Record<string, unknown>, detail?: unknown) => Promise<unknown>) => Promise<unknown>,
    purpose?: string,
  ) => {
    mocks.sessions += 1;

    return run(async (name, args, detail) => {
      mocks.reads.push({ name, args, detail, purpose });
      await mocks.gates[Number(args.id)];

      if (mocks.readError) {
        throw mocks.readError;
      }

      return mocks.activities[Number(args.id)] ?? { id: Number(args.id) };
    });
  },
  withKyronWriter: async () => {
    throw new Error("Nothing here writes to Kyron.");
  },
  kyronAccess: async () => "read_only",
}));
vi.mock("@/server/identity/current-user", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/identity/current-user")>()),
  getCurrentUser: async () => mocks.user,
}));

import { NextRequest } from "next/server";

import { GET as getRoute, HEAD as headRoute } from "@/app/api/qa/runs/[id]/rendered-videos/[[...item]]/route";
import { renderedCaptionsUrl, renderedVideoUrl } from "@/features/qa/api";
import {
  forgetRenderedVideoLinks,
  openRenderedVideo,
  parseRenderedActivity,
  readRenderedActivities,
  readRenderedCaptions,
  RenderedVideoMissingError,
} from "@/server/kyron-content/rendered-videos";
import { VIDEO_CHUNK_BYTES } from "@/server/kyron-content/video-range";
import { KyronMcpError } from "@/server/kyron-mcp/errors";
import * as repository from "@/server/qa/repository";
import { createRunRecord } from "@/server/qa/run-records";
import { buildSnapshot } from "@/server/qa/snapshot";

const store = repository as unknown as { reset(): void };

// Signed links as Kyron returns them; none may reach a response, an error or a log.
const VIDEO = "https://storage.googleapis.com/kyron-bucket/lecture-504105?GoogleAccessId=x&Expires=1&Signature=VIDEOSECRET";
const QUESTION = "https://storage.googleapis.com/kyron-bucket/question-504105?Signature=QUESTIONSECRET";
const OTHER = "https://storage.googleapis.com/kyron-bucket/lecture-504106?Signature=OTHERSECRET";
const CAPTIONS = "https://storage.googleapis.com/kyron-bucket/captions-504105?Signature=CAPTIONSECRET";
const SECRETS = /SECRET|storage\.googleapis|https?:/;

// The start of an MP4: a box size, then "ftyp".
const MP4 = new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 1, 2, 3, 4]);
const TOTAL = 5_000_000;
const VTT = "WEBVTT\n\n00:00.000 --> 00:02.000\nA PDE relates partial derivatives.\n";

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  store.reset();
  forgetRenderedVideoLinks();
  mocks.reads.length = 0;
  mocks.sessions = 0;
  mocks.gates = {};
  mocks.readError = null;
  mocks.activities = { 504105: lectureActivity(), 504106: otherActivity() };
  mocks.user = { id: "owner-1", name: "Tester", email: "t@example.com", role: "admin" };
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (_url, init) => videoAnswer(rangeOf(init)));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("reading a course's rendered videos from Kyron", () => {
  it("reads each activity once, in one session, for its narrated videos' states and captions", async () => {
    const activities = await readRenderedActivities([504105, 504106, 504105]);

    expect(mocks.sessions).toBe(1);
    expect(mocks.reads).toEqual([
      { name: "get_lesson_activity", args: { id: 504105 }, detail: { activityId: 504105 }, purpose: "review.video" },
      { name: "get_lesson_activity", args: { id: 504106 }, detail: { activityId: 504106 }, purpose: "review.video" },
    ]);

    const lecture = activities.get(504105);

    expect(lecture?.durationSeconds).toBe(59.83);
    expect([...(lecture?.parts.keys() ?? [])]).toEqual(["lecture_video", "question_video"]);
    expect(lecture?.parts.get("lecture_video")).toMatchObject({ status: "ready" });
    expect([...(lecture?.parts.get("lecture_video")?.captions.keys() ?? [])]).toEqual(["en"]);
    expect(lecture?.parts.get("question_video")).toMatchObject({ status: "failed" });
    expect(activities.get(504106)?.parts.get("lecture_video")).toMatchObject({ status: "rendering" });
  });

  it("plays a video as soon as its own activity is read, while the list reads the rest", async () => {
    let release = () => undefined as void;

    mocks.gates[504106] = new Promise<void>((resolve) => {
      release = resolve;
    });

    const list = readRenderedActivities([504105, 504106]);
    const answer = await openRenderedVideo(504105, "lecture_video", "bytes=0-1");

    expect(answer.status).toBe(206);
    // One session for the list; the video used its read.
    expect(mocks.sessions).toBe(1);

    release();
    expect((await list).size).toBe(2);
    expect(mocks.reads).toHaveLength(2);
  });

  it("keeps playing from the kept links while a list refresh reads Kyron, and after it fails", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-07T12:00:00Z"));
    await readRenderedActivities([504105]);

    // A minute and a half later the list reads again, and Kyron refuses.
    vi.setSystemTime(new Date("2026-12-07T12:01:30Z"));
    mocks.readError = new KyronMcpError("KYRON_MCP_UNAVAILABLE", "Kyron asked to wait (HTTP 429).", true);
    await expect(readRenderedActivities([504105])).rejects.toThrow("HTTP 429");

    expect((await openRenderedVideo(504105, "lecture_video", "bytes=0-1")).status).toBe(206);
    expect(String(fetchMock.mock.calls.at(-1)?.[0])).toBe(VIDEO);
    expect(mocks.reads).toHaveLength(2);

    // A refresh that succeeds replaces the links for playing.
    const NEW_VIDEO = `${VIDEO.replace("VIDEOSECRET", "NEWSECRET")}`;

    mocks.readError = null;
    mocks.activities[504105] = { ...lectureActivity(), lecture_video: { ...lectureActivity().lecture_video, video_url: NEW_VIDEO } };
    await readRenderedActivities([504105]);
    await openRenderedVideo(504105, "lecture_video", "bytes=0-1");

    expect(String(fetchMock.mock.calls.at(-1)?.[0])).toBe(NEW_VIDEO);
    expect(mocks.reads).toHaveLength(3);
  });

  it("knows each state Kyron gives, and keeps only https links and valid caption languages", () => {
    const parsed = parseRenderedActivity({
      id: 1,
      video_duration: "60",
      lecture_video: { video_url: "http://insecure.example/v.mp4", video_status: "ok", subtitle_tracks: { en: CAPTIONS } },
      question_video: { video_url: null, video_status: null, subtitle_tracks: { "EN!": CAPTIONS, fr: "ftp://x" } },
      activity_question_video: { video_url: VIDEO, video_status: null },
      wait_video: { video_url: VIDEO, video_status: "ok" },
    });

    expect(parsed.durationSeconds).toBeNull();
    expect(parsed.parts.get("lecture_video")).toMatchObject({ status: "missing", video: null });
    expect(parsed.parts.get("question_video")?.captions.size).toBe(0);
    expect(parsed.parts.get("question_video")?.status).toBe("missing");
    expect(parsed.parts.get("activity_question_video")?.status).toBe("ready");
    // Wait videos are silent and never shown.
    expect(parsed.parts.has("wait_video" as never)).toBe(false);
  });

  it("keeps a read for the list a minute, and the links for playing much longer", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-07T12:00:00Z"));

    await readRenderedActivities([504105]);
    await readRenderedActivities([504105]);
    expect(mocks.reads).toHaveLength(1);

    vi.setSystemTime(new Date("2026-12-07T12:01:30Z"));
    await readRenderedActivities([504105]);
    expect(mocks.reads).toHaveLength(2);

    // Playing uses the kept links for many minutes.
    vi.setSystemTime(new Date("2026-12-07T12:15:00Z"));
    await openRenderedVideo(504105, "lecture_video", "bytes=0-");
    expect(mocks.reads).toHaveLength(2);
  });
});

describe("playing a rendered video", () => {
  it("answers bytes=0- with at most 8 MB, exactly the bytes it announces, once it is an MP4", async () => {
    const answer = await openRenderedVideo(504105, "lecture_video", "bytes=0-");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe(VIDEO);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: "manual", headers: { Range: `bytes=0-${VIDEO_CHUNK_BYTES - 1}` } });
    expect(answer.status).toBe(206);
    expect(answer.headers).toMatchObject({
      "Content-Type": "video/mp4",
      "Accept-Ranges": "bytes",
      "Content-Range": `bytes 0-15/${TOTAL}`,
      "Content-Length": "16",
      "Cache-Control": "private, max-age=600",
      "X-Content-Type-Options": "nosniff",
    });
    expect(await bytesOf(answer.body)).toEqual(MP4);
    expect(JSON.stringify(answer.headers)).not.toMatch(SECRETS);
  });

  it("keeps Safari's two-byte probe exact, and answers a later range as asked", async () => {
    const probe = await openRenderedVideo(504105, "lecture_video", "bytes=0-1");

    expect(fetchMock.mock.calls[0][1]).toMatchObject({ headers: { Range: "bytes=0-1" } });
    expect(probe.headers["Content-Range"]).toBe(`bytes 0-1/${TOTAL}`);
    expect(await bytesOf(probe.body)).toEqual(MP4.subarray(0, 2));

    const later = await openRenderedVideo(504105, "lecture_video", "bytes=4000000-");

    expect(fetchMock.mock.calls[1][1]).toMatchObject({ headers: { Range: `bytes=4000000-${4_000_000 + VIDEO_CHUNK_BYTES - 1}` } });
    expect(later.headers["Content-Range"]).toBe(`bytes 4000000-4000015/${TOTAL}`);
  });

  it("cuts an answer longer than announced, and fails one that ends early", async () => {
    fetchMock.mockImplementationOnce(async () => partial(new Uint8Array([...MP4, 9, 9, 9, 9]), "bytes 0-15/5000000"));

    expect(await bytesOf((await openRenderedVideo(504105, "lecture_video", "bytes=0-")).body)).toEqual(MP4);

    fetchMock.mockImplementationOnce(async () => partial(MP4.subarray(0, 12), "bytes 0-15/5000000"));

    await expect(bytesOf((await openRenderedVideo(504105, "lecture_video", "bytes=0-")).body)).rejects.toThrow(
      "stopped before it finished",
    );
  });

  it("refuses what is not an MP4, by its type or its first bytes", async () => {
    fetchMock.mockImplementationOnce(async () => partial(MP4, "bytes 0-15/5000000", "text/html"));
    await expectRefusal(openRenderedVideo(504105, "lecture_video", "bytes=0-"), "not an MP4");

    fetchMock.mockImplementationOnce(async () => partial(new TextEncoder().encode("<html><body>hi!!"), "bytes 0-15/5000000"));
    await expectRefusal(openRenderedVideo(504105, "lecture_video", "bytes=0-"), "not an MP4");
  });

  it("refuses bytes other than those asked for", async () => {
    fetchMock.mockImplementationOnce(async () => partial(MP4, "bytes 16-31/5000000"));
    await expectRefusal(openRenderedVideo(504105, "lecture_video", "bytes=0-"), "did not send the part of the video asked for");

    fetchMock.mockImplementationOnce(async () => new Response(new Uint8Array(MP4), { status: 200, headers: { "content-type": "video/mp4" } }));
    await expectRefusal(openRenderedVideo(504105, "lecture_video", "bytes=100-"), "did not send the part of the video asked for");
  });

  it("serves the start of the file when the storage ignores the range", async () => {
    fetchMock.mockImplementationOnce(
      async () => new Response(new Uint8Array(MP4), { status: 200, headers: { "content-type": "video/mp4", "content-length": "16" } }),
    );

    const answer = await openRenderedVideo(504105, "lecture_video", "bytes=0-");

    expect(answer.status).toBe(206);
    expect(answer.headers["Content-Range"]).toBe("bytes 0-15/16");
    expect(await bytesOf(answer.body)).toEqual(MP4);
  });

  it("passes on a range outside the file as a 416, and refuses a range it cannot read", async () => {
    fetchMock.mockImplementationOnce(async () => new Response(null, { status: 416, headers: { "content-range": `bytes */${TOTAL}` } }));

    expect(await openRenderedVideo(504105, "lecture_video", `bytes=${TOTAL}-`)).toMatchObject({
      status: 416,
      headers: { "Content-Range": `bytes */${TOTAL}` },
      body: null,
    });
    expect(await openRenderedVideo(504105, "lecture_video", "bytes=0-1,5-9")).toMatchObject({ status: 416, body: null });
    expect(await openRenderedVideo(504105, "lecture_video", "items=0-1")).toMatchObject({ status: 416, body: null });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("answers HEAD with the file's size and type, without its bytes", async () => {
    const answer = await openRenderedVideo(504105, "lecture_video", null, { head: true });

    expect(fetchMock.mock.calls[0][1]).toMatchObject({ headers: { Range: "bytes=0-0" } });
    expect(answer).toMatchObject({
      status: 200,
      headers: { "Content-Type": "video/mp4", "Content-Length": String(TOTAL), "Accept-Ranges": "bytes" },
      body: null,
    });
  });

  it("reads once more when Kyron's storage refuses a kept link (it may have expired)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-07T12:00:00Z"));
    await readRenderedActivities([504105]);
    vi.setSystemTime(new Date("2026-12-07T12:05:00Z"));
    fetchMock.mockImplementationOnce(async () => new Response("expired", { status: 403 }));

    const answer = await openRenderedVideo(504105, "lecture_video", "bytes=0-");

    expect(answer.status).toBe(206);
    expect(mocks.reads).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("reads Kyron again for a refused link at most once a minute, and gives up after a second refusal", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-07T12:00:00Z"));
    fetchMock.mockImplementation(async () => new Response("no", { status: 403 }));

    // A fresh link refused: no read again.
    await expectRefusal(openRenderedVideo(504105, "lecture_video", "bytes=0-"), "HTTP 403");
    expect(mocks.reads).toHaveLength(1);

    // Asked again within the minute: the read is too new to be the cause.
    for (let request = 0; request < 5; request += 1) {
      await expectRefusal(openRenderedVideo(504105, "lecture_video", "bytes=0-"), "HTTP 403");
    }

    expect(mocks.reads).toHaveLength(1);

    vi.setSystemTime(new Date("2026-12-07T12:01:30Z"));
    await expectRefusal(openRenderedVideo(504105, "lecture_video", "bytes=0-"), "HTTP 403");
    expect(mocks.reads).toHaveLength(2);
  });

  it("does not let a video or captions Kyron lacks make each request read Kyron", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-07T12:00:00Z"));

    for (let request = 0; request < 5; request += 1) {
      await expect(readRenderedCaptions(504105, "lecture_video", "fr")).rejects.toBeInstanceOf(RenderedVideoMissingError);
      await expect(openRenderedVideo(504105, "activity_question_video", "bytes=0-")).rejects.toBeInstanceOf(RenderedVideoMissingError);
    }

    expect(mocks.reads).toHaveLength(1);

    // A minute later Kyron may have it: one read.
    vi.setSystemTime(new Date("2026-12-07T12:01:30Z"));
    await expect(readRenderedCaptions(504105, "lecture_video", "fr")).rejects.toBeInstanceOf(RenderedVideoMissingError);
    expect(mocks.reads).toHaveLength(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads again rather than use a kept read from before the render was recorded as over", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-07T12:00:00Z"));
    await readRenderedActivities([504105]);

    // The re-render was recorded as over after that read.
    vi.setSystemTime(new Date("2026-12-07T12:00:20Z"));
    await openRenderedVideo(504105, "lecture_video", "bytes=0-1", { notBefore: Date.parse("2026-12-07T12:00:10Z") });
    expect(mocks.reads).toHaveLength(2);

    await readRenderedActivities([504105], { notBefore: Date.parse("2026-12-07T12:00:10Z") });
    expect(mocks.reads).toHaveLength(2);
  });

  it("answers a download (no Range header) with the whole video, checked to be an MP4", async () => {
    fetchMock.mockImplementationOnce(
      async () => new Response(new Uint8Array(MP4), { status: 200, headers: { "content-type": "video/mp4", "content-length": "16" } }),
    );

    const answer = await openRenderedVideo(504105, "lecture_video", null);

    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: "manual" });
    expect(rangeOf(fetchMock.mock.calls[0][1])).toBeNull();
    expect(answer.status).toBe(200);
    expect(answer.headers).toMatchObject({ "Content-Type": "video/mp4", "Content-Length": "16", "Accept-Ranges": "bytes" });
    expect(answer.headers["Content-Range"]).toBeUndefined();
    expect(await bytesOf(answer.body)).toEqual(MP4);

    fetchMock.mockImplementationOnce(async () => partial(MP4, "bytes 0-15/5000000"));
    await expectRefusal(openRenderedVideo(504105, "lecture_video", ""), "did not send the whole video");

    fetchMock.mockImplementationOnce(
      async () => new Response(new TextEncoder().encode("<html><body>hi!!"), { status: 200, headers: { "content-type": "video/mp4", "content-length": "16" } }),
    );
    await expectRefusal(openRenderedVideo(504105, "lecture_video", null), "not an MP4");
  });

  it("follows redirects only to https addresses, and never downloads an http link", async () => {
    fetchMock.mockImplementationOnce(async () => new Response(null, { status: 302, headers: { location: "http://evil.example/v.mp4" } }));
    await expectRefusal(openRenderedVideo(504105, "lecture_video", "bytes=0-"), "not an https link");

    mocks.activities[504106] = { id: 504106, lecture_video: { video_url: "http://insecure.example/v.mp4", video_status: "ok" } };
    await expect(openRenderedVideo(504106, "lecture_video", "bytes=0-")).rejects.toBeInstanceOf(RenderedVideoMissingError);
    expect(fetchMock.mock.calls.map(([url]) => String(url))).not.toContain("http://insecure.example/v.mp4");
  });

  it("keeps the link out of every error", async () => {
    fetchMock.mockImplementationOnce(async () => {
      throw new TypeError(`fetch failed for ${VIDEO}`);
    });

    const error = await expectRefusal(openRenderedVideo(504105, "lecture_video", "bytes=0-"), "network error or timeout");

    expect(error.retryable).toBe(true);
  });

  it("passes the browser's stop on to Kyron's storage", async () => {
    const controller = new AbortController();

    await openRenderedVideo(504105, "lecture_video", "bytes=0-", { signal: controller.signal });

    const signal = fetchMock.mock.calls[0][1]?.signal as AbortSignal;

    expect(signal.aborted).toBe(false);
    controller.abort();
    expect(signal.aborted).toBe(true);
  });
});

describe("a rendered video's captions", () => {
  it("serves Kyron's WebVTT captions", async () => {
    fetchMock.mockImplementationOnce(async () => new Response(VTT, { headers: { "content-type": "text/vtt" } }));

    expect(await readRenderedCaptions(504105, "lecture_video", "en")).toBe(VTT);
    expect(String(fetchMock.mock.calls[0][0])).toBe(CAPTIONS);
  });

  it("refuses captions that are not WebVTT or too large, and a language Kyron does not have", async () => {
    fetchMock.mockImplementationOnce(async () => new Response("<html>", { headers: { "content-type": "text/html" } }));
    await expectRefusal(readRenderedCaptions(504105, "lecture_video", "en"), "not a WebVTT file");

    fetchMock.mockImplementationOnce(async () => new Response(`WEBVTT\n\n${"x".repeat(1024 * 1024)}`));
    await expectRefusal(readRenderedCaptions(504105, "lecture_video", "en"), "not a WebVTT file of at most 1 MB");

    await expect(readRenderedCaptions(504105, "lecture_video", "fr")).rejects.toBeInstanceOf(RenderedVideoMissingError);
  });
});

describe("the rendered video routes", () => {
  it("list the approved course's narrated videos in course order, without a link", async () => {
    const run = await savedRun();
    const response = await getRoute(request(`/api/qa/runs/${run.id}/rendered-videos`), context(run.id));
    const text = await response.text();

    expect(response.status).toBe(200);
    expect(JSON.parse(text)).toMatchObject({
      runId: run.id,
      render: 1,
      videos: [
        { activityId: "504105", part: "lecture_video", status: "ready", durationSeconds: 59.83, captionLanguages: ["en"] },
        { activityId: "504105", part: "question_video", status: "failed", durationSeconds: null, captionLanguages: [] },
        { activityId: "504106", part: "lecture_video", status: "rendering", durationSeconds: null, captionLanguages: [] },
      ],
    });
    expect(text).not.toMatch(SECRETS);
    expect(mocks.reads.map((read) => read.purpose)).toEqual(["review.video", "review.video"]);
  });

  it("list nothing before a render finished, during a re-render, or after a request that failed", async () => {
    const cases: Array<Partial<StoredQaRun>> = [
      { renderOutcome: null, videoRequests: 0, media: null },
      { renderOutcome: outcome("not_sent") },
      { pendingSteps: [{ kind: "video_poll", attempt: 1 }] },
      { renderApproval: null },
    ];

    for (const [index, overrides] of cases.entries()) {
      store.reset();

      const run = await savedRun(overrides);
      const response = await getRoute(request(`/api/qa/runs/${run.id}/rendered-videos`), context(run.id));

      expect(response.status, String(index)).toBe(404);
    }

    expect(mocks.reads).toEqual([]);
  });

  it("list the videos of a render from before its result was recorded, once its narration was checked", async () => {
    const run = await savedRun({
      renderOutcome: undefined,
      media: { fileName: "Kyron captions", byteSize: 10, source: "kyron_mcp", status: "checked", transcript: "", message: null },
    });

    expect((await getRoute(request(`/api/qa/runs/${run.id}/rendered-videos`), context(run.id))).status).toBe(200);
  });

  it("stream a range of a video of the course, as an MP4 kept private", async () => {
    const run = await savedRun();
    const response = await getRoute(
      request(renderedVideoUrl(run.id, "504105", "lecture_video", 1), { range: "bytes=0-1" }),
      context(run.id, ["video"]),
    );

    expect(response.status).toBe(206);
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "content-type": "video/mp4",
      "content-range": `bytes 0-1/${TOTAL}`,
      "content-length": "2",
      "accept-ranges": "bytes",
      "cache-control": "private, max-age=600",
      "x-content-type-options": "nosniff",
    });
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(MP4.subarray(0, 2));

    const head = await headRoute(
      request(renderedVideoUrl(run.id, "504105", "lecture_video", 1), { method: "HEAD" }),
      context(run.id, ["video"]),
    );

    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(TOTAL));
    expect((await headRoute(request(`/api/qa/runs/${run.id}/rendered-videos`, { method: "HEAD" }), context(run.id))).status).toBe(405);
  });

  it("refuse a video that is not one of the course's narrated videos, or from another render, without reading Kyron", async () => {
    const run = await savedRun();

    for (const [activityId, part, render] of [
      ["999999", "lecture_video", 1],
      // 504106 has no narrated question video in the approved course.
      ["504106", "question_video", 1],
      // A page from before a re-render asks for the earlier render's video.
      ["504105", "lecture_video", 2],
    ] as const) {
      const response = await getRoute(request(renderedVideoUrl(run.id, activityId, part, render)), context(run.id, ["video"]));

      expect(response.status, `${activityId}/${part}/${render}`).toBe(404);
    }

    for (const query of [
      "",
      "?activity=504105",
      "?activity=504105&part=wait_video&render=1",
      "?activity=abc&part=lecture_video&render=1",
      "?activity=504105&part=lecture_video",
      "?activity=504105&part=lecture_video&render=0",
    ]) {
      expect((await getRoute(request(`/api/qa/runs/${run.id}/rendered-videos/video${query}`), context(run.id, ["video"]))).status, query).toBe(400);
    }

    expect((await getRoute(request(`/api/qa/runs/${run.id}/rendered-videos/other`), context(run.id, ["other"]))).status).toBe(404);
    expect((await getRoute(request("/api/qa/runs/not-a-run/rendered-videos"), context("not-a-run"))).status).toBe(400);
    expect(mocks.reads).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answer a refused download with a message that holds no link", async () => {
    const run = await savedRun();

    fetchMock.mockImplementationOnce(async () => partial(MP4, "bytes 0-15/5000000", "text/html"));

    const response = await getRoute(
      request(renderedVideoUrl(run.id, "504105", "lecture_video", 1), { range: "bytes=0-" }),
      context(run.id, ["video"]),
    );
    const text = await response.text();

    expect(response.status).toBe(502);
    expect(text).toContain("not an MP4");
    expect(text).not.toMatch(SECRETS);
  });

  it("serve the captions as WebVTT, and take only a caption language", async () => {
    const run = await savedRun();

    fetchMock.mockImplementationOnce(async () => new Response(VTT, { headers: { "content-type": "text/vtt" } }));

    const response = await getRoute(request(renderedCaptionsUrl(run.id, "504105", "lecture_video", 1, "en")), context(run.id, ["captions"]));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/vtt; charset=utf-8");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await response.text()).toBe(VTT);

    const bad = await getRoute(
      request(`/api/qa/runs/${run.id}/rendered-videos/captions?activity=504105&part=lecture_video&render=1&lang=../x`),
      context(run.id, ["captions"]),
    );

    expect(bad.status).toBe(400);
  });
});

// Kyron's lecture activity: a rendered lecture video with English captions
// and a question video that failed, each with signed links.
function lectureActivity() {
  return {
    id: 504105,
    name: "What is a PDE?",
    activity_type: "lecture",
    video_duration: 59.83,
    lecture_video: { video_url: VIDEO, video_status: "ok", subtitle_tracks: { en: CAPTIONS }, image_url: null, scenes: [] },
    question_video: { video_url: QUESTION, video_status: "error", subtitle_tracks: {}, scenes: [] },
    wait_video: { video_url: VIDEO, video_status: "ok", scenes: [] },
  };
}

function otherActivity() {
  return {
    id: 504106,
    name: "Linear or not?",
    activity_type: "lecture",
    lecture_video: { video_url: OTHER, video_status: "processing", subtitle_tracks: {}, scenes: [] },
  };
}

// A 206 for the asked range, with the MP4's first bytes (16 at most).
function videoAnswer(range: string | null): Response {
  const match = /^bytes=(\d+)-(\d+)$/.exec(range ?? "");
  const start = match ? Number(match[1]) : 0;
  const end = Math.min(match ? Number(match[2]) : TOTAL - 1, start + MP4.byteLength - 1, TOTAL - 1);

  return partial(MP4.subarray(0, end - start + 1), `bytes ${start}-${end}/${TOTAL}`);
}

function partial(body: Uint8Array, contentRange: string, type = "video/mp4"): Response {
  return new Response(new Uint8Array(body), {
    status: 206,
    headers: { "content-type": type, "content-range": contentRange, "content-length": String(body.byteLength) },
  });
}

function rangeOf(init: RequestInit | undefined): string | null {
  const headers = init?.headers as Record<string, string> | undefined;

  return headers?.Range ?? null;
}

async function bytesOf(body: ReadableStream<Uint8Array> | null): Promise<Uint8Array> {
  return new Uint8Array(await new Response(body).arrayBuffer());
}

async function expectRefusal(promise: Promise<unknown>, message: string): Promise<KyronMcpError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );

  expect(error).toBeInstanceOf(KyronMcpError);
  expect((error as Error).message).toContain(message);
  expect((error as Error).message).not.toMatch(SECRETS);

  return error as KyronMcpError;
}

function request(path: string, { method = "GET", range }: { method?: string; range?: string } = {}): NextRequest {
  return new NextRequest(`http://localhost:3000${path}`, { method, headers: range ? { range } : {} });
}

function context(id: string, item?: string[]) {
  return { params: Promise.resolve({ id, item }) };
}

function outcome(status: QaRenderOutcome["status"]): QaRenderOutcome {
  return { status, render: 1, at: "2026-12-07T12:00:00.000Z", failedActivityIds: [], snapshotId: null };
}

function reviewScene(id: string, part: string, narration: string | null): KyronReviewScene {
  return {
    id,
    part,
    partLabel: part === "lecture_video" ? "Lecture video" : "Question video",
    title: null,
    onScreenText: null,
    narration,
    layout: "image_left",
    avatarStyle: "circular",
    imageFit: null,
    formatPage: null,
    media: { hasPicture: false, generationFailed: false },
  };
}

// The approval copy: 504105 narrates a lecture and a question video (and a
// silent wait video); 504106 narrates a lecture video and has a silent question video.
function courseReview(): KyronCourseReview {
  const activity = (id: string, scenes: KyronReviewScene[]) => ({
    id,
    name: `Activity ${id}`,
    kyronType: "lecture",
    typeLabel: "Lecture",
    sectionId: null,
    script: null,
    question: null,
    explanation: null,
    modelAnswer: null,
    options: [],
    modelAnswers: [],
    questionBank: [],
    knowledge: [],
    scenes,
  });

  return {
    lessonFields: [{ label: "Name", value: "PDEs" }],
    presentation: [],
    sections: [],
    misconceptions: [],
    vocabulary: [],
    activities: [
      activity("504105", [
        reviewScene("610135", "lecture_video", "A PDE relates partial derivatives."),
        reviewScene("610140", "question_video", "Which of these is a PDE?"),
        reviewScene("610141", "wait_video", null),
      ]),
      activity("504106", [reviewScene("610150", "lecture_video", "Linear or not?"), reviewScene("610151", "question_video", " ")]),
    ],
  };
}

async function savedRun(overrides: Partial<StoredQaRun> = {}) {
  const now = new Date().toISOString();
  const lesson: QaLesson = await repository.saveLesson({
    id: "lesson-1",
    title: "PDEs",
    domain: "cpe",
    workspaceId: "ws-1",
    ownerId: "owner-1",
    kyronLessonId: 14854,
    createdAt: now,
    createdBy: "Tester",
    latestSnapshotId: null,
    latestRunId: null,
  });
  const packet: LessonPacket = {
    lesson: {
      title: "PDEs",
      description: null,
      audience: "Engineers",
      learningObjectives: ["Classify PDEs."],
      durationSeconds: 480,
      assetType: "lesson",
    },
    activities: [],
    references: [],
    review: courseReview(),
  };
  const snapshot = await repository.saveSnapshot(
    buildSnapshot({ createdBy: "Tester", lessonId: lesson.id, packet, source: "kyron_mcp" }),
  );
  const rubric = { version: "test", approval: null, criteria: [] } as unknown as QaRubricPack;
  const run: StoredQaRun = {
    ...createRunRecord({
      createdBy: "Tester",
      lesson,
      rubric,
      snapshotId: snapshot.id,
      source: "kyron_mcp",
      steps: [],
      target: "lesson",
    }),
    stage: "passed",
    renderApproval: {
      status: "approved",
      requestedAt: now,
      snapshotId: snapshot.id,
      decidedBy: "Tester",
      decidedAt: now,
      rendersAllowed: 2,
    },
    videoRequests: 1,
    renderOutcome: outcome("done"),
    media: { fileName: "Kyron captions", byteSize: 10, source: "kyron_mcp", status: "checked", transcript: "", message: null },
    ...overrides,
  };

  await repository.saveRun(run);

  return run;
}
