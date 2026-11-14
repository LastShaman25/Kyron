import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LessonPacket } from "@/server/qa/types";
import type { KyronCourseReview, KyronReviewScene, QaLesson, QaRubricPack, QaVideoFormatResult } from "@/types/api";

const mocks = vi.hoisted(() => ({
  // Kyron's activity records by id, as get_lesson_activity returns them.
  activities: {} as Record<number, unknown>,
  reads: [] as Array<{ name: string; args: Record<string, unknown>; detail: unknown; purpose: unknown }>,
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
  ) =>
    run(async (name, args, detail) => {
      mocks.reads.push({ name, args, detail, purpose });

      return mocks.activities[Number(args.id)] ?? { id: Number(args.id) };
    }),
  withKyronWriter: async () => {
    throw new Error("Nothing here writes to Kyron.");
  },
  hasKyronWriteAccess: async () => false,
}));
vi.mock("@/server/identity/current-user", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/identity/current-user")>()),
  getCurrentUser: async () => mocks.user,
}));

import { NextRequest } from "next/server";

import { GET as getFormatBackgroundRoute } from "@/app/api/qa/runs/[id]/format-background/route";
import { GET as getScenePictureRoute } from "@/app/api/qa/runs/[id]/scene-picture/route";
import { formatBackgroundUrl, scenePictureUrl } from "@/features/qa/api";
import { forgetScenePictureLinks, MAX_PICTURE_BYTES, readScenePicture } from "@/server/kyron-content/scene-picture";
import { createSceneLinkCache } from "@/server/kyron-content/scene-link-cache";
import { logEvent } from "@/server/logging/writer";
import { KyronMcpError } from "@/server/kyron-mcp/errors";
import * as repository from "@/server/qa/repository";
import { createRunRecord } from "@/server/qa/run-records";
import { buildSnapshot } from "@/server/qa/snapshot";
import { readFormatPage } from "@/server/video-formats/cards";

const store = repository as unknown as { reset(): void };

// Signed links as Kyron returns them; none may reach a response, an error or a log.
const LINK = "https://cdn.kyron.example/signed/scene-610135.png?X-Amz-Signature=PICTURESECRET";
const THUMBNAIL = "https://cdn.kyron.example/signed/thumb.png?sig=THUMBSECRET";
const SECRETS = /SECRET|cdn\.kyron|storage\.kyron|https?:/;

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16]);
const GIF = new TextEncoder().encode("GIF89a....");
const WEBP = new Uint8Array([...new TextEncoder().encode("RIFF"), 0x10, 0, 0, 0, ...new TextEncoder().encode("WEBPVP8 ")]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  store.reset();
  forgetScenePictureLinks();
  vi.mocked(logEvent).mockClear();
  mocks.reads.length = 0;
  mocks.activities = { 504105: kyronActivity(), 504106: otherKyronActivity() };
  mocks.user = { id: "owner-1", name: "Tester", email: "t@example.com", role: "admin" };
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => picture(PNG, "image/png"));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("reading a scene's picture from Kyron", () => {
  it("downloads the scene's picture (not its preview) with one course review read", async () => {
    const result = await readScenePicture(504105, "610135");

    expect(result).toEqual({ bytes: PNG, contentType: "image/png" });
    expect(mocks.reads).toEqual([
      { name: "get_lesson_activity", args: { id: 504105 }, detail: { activityId: 504105, sceneId: "610135" }, purpose: "review.view" },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe(LINK);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: "manual" });
    // The read's log detail carries ids only.
    expect(JSON.stringify(mocks.reads)).not.toMatch(SECRETS);
  });

  it("finds a scene in any of the activity's videos, and accepts each picture type", async () => {
    for (const [bytes, type] of [[JPEG, "image/jpeg"], [GIF, "image/gif"], [WEBP, "image/webp"]] as const) {
      fetchMock.mockImplementationOnce(async () => picture(bytes, `${type}; charset=binary`));

      expect(await readScenePicture(504105, "610140")).toEqual({ bytes, contentType: type });
    }
  });

  it("returns nothing for a scene that is not in that activity, or has no picture", async () => {
    expect(await readScenePicture(504105, "610150")).toBeNull();
    expect(await readScenePicture(504105, "610136")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses an activity record that is not the one asked for", async () => {
    mocks.activities[504105] = { ...kyronActivity(), id: 504106 };

    await expect(readScenePicture(504105, "610135")).rejects.toThrow("unexpected response");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses links that are not https, without downloading them", async () => {
    for (const link of [
      "http://cdn.kyron.example/signed/p.png?sig=PLAINSECRET",
      "[link removed]",
      "data:image/png;base64,SECRET",
      "javascript:alert('SECRET')",
    ]) {
      mocks.activities[504105] = kyronActivity(link);
      forgetScenePictureLinks();

      const error = await readScenePicture(504105, "610135").catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(KyronMcpError);
      expect((error as Error).message).toBe("Kyron's picture link is not an https link, so it was not downloaded.");
    }

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("follows redirects only to https addresses", async () => {
    fetchMock
      .mockImplementationOnce(async () => redirect("https://storage.kyron.example/file.png?sig=REDIRECTSECRET"))
      .mockImplementationOnce(async () => picture(PNG, "image/png"));

    expect(await readScenePicture(504105, "610135")).toEqual({ bytes: PNG, contentType: "image/png" });
    expect(fetchMock.mock.calls.map(([url, init]) => [String(url), init?.redirect])).toEqual([
      [LINK, "manual"],
      ["https://storage.kyron.example/file.png?sig=REDIRECTSECRET", "manual"],
    ]);

    fetchMock.mockReset();
    fetchMock.mockImplementationOnce(async () => redirect("http://storage.kyron.example/file.png?sig=REDIRECTSECRET"));

    await expectRefusal(readScenePicture(504105, "610135"), "not an https link");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => redirect("https://storage.kyron.example/again?sig=LOOPSECRET"));

    await expectRefusal(readScenePicture(504105, "610135"), "redirected too many times");
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("refuses other types, SVG included, even under a picture's type", async () => {
    for (const [body, type] of [
      [SVG, "image/svg+xml"],
      [new TextEncoder().encode("<html>SECRET</html>"), "text/html"],
      [PNG, "application/octet-stream"],
      [PNG, ""],
      [SVG, "image/png"],
      [new Uint8Array(0), "image/png"],
    ] as const) {
      fetchMock.mockImplementationOnce(async () => picture(body, type));

      await expectRefusal(readScenePicture(504105, "610135"), "not a PNG, JPEG, WebP or GIF image");
    }
  });

  it("refuses pictures over 10 MB, by their declared length and while reading", async () => {
    fetchMock.mockImplementationOnce(async () =>
      picture(PNG, "image/png", { "content-length": String(MAX_PICTURE_BYTES + 1) }),
    );

    await expectRefusal(readScenePicture(504105, "610135"), "larger than 10 MB");

    let chunksSent = 0;

    fetchMock.mockImplementationOnce(async () => {
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          chunksSent += 1;
          controller.enqueue(chunksSent === 1 ? PNG : new Uint8Array(1024 * 1024));
        },
      });

      return new Response(body, { headers: { "content-type": "image/png" } });
    });

    await expectRefusal(readScenePicture(504105, "610135"), "larger than 10 MB");
    // Reading stops once the limit is passed.
    expect(chunksSent).toBeLessThanOrEqual(13);
  });

  it("keeps the link out of every error, for failed downloads too", async () => {
    fetchMock.mockImplementationOnce(async () => {
      throw new TypeError(`fetch failed: ${LINK}`);
    });

    const offline = await expectRefusal(readScenePicture(504105, "610135"), "network error or timeout");

    expect(offline.retryable).toBe(true);

    forgetScenePictureLinks();
    fetchMock.mockImplementationOnce(async () => new Response(`AccessDenied for ${LINK}`, { status: 403 }));

    const denied = await expectRefusal(readScenePicture(504105, "610135"), "(HTTP 403)");

    expect(denied.retryable).toBe(false);

    fetchMock.mockImplementationOnce(async () => new Response("busy", { status: 503 }));

    expect((await expectRefusal(readScenePicture(504105, "610135"), "(HTTP 503)")).retryable).toBe(true);
  });
});

describe("keeping an activity's picture links for a minute", () => {
  const OTHER_LINK = "https://cdn.kyron.example/signed/q.png?sig=QSECRET";
  const NEW_LINK = "https://cdn.kyron.example/signed/scene-610135-new.png?sig=NEWSECRET";
  const fetched = () => fetchMock.mock.calls.map(([url]) => String(url));

  it("reads an activity once for the pictures of its scenes, also at the same time", async () => {
    expect(await readScenePicture(504105, "610135")).toEqual({ bytes: PNG, contentType: "image/png" });
    expect(await readScenePicture(504105, "610140")).toEqual({ bytes: PNG, contentType: "image/png" });
    expect(mocks.reads).toHaveLength(1);
    expect(fetched()).toEqual([LINK, OTHER_LINK]);

    forgetScenePictureLinks();
    mocks.reads.length = 0;

    await Promise.all([
      readScenePicture(504105, "610135"),
      readScenePicture(504105, "610140"),
      readScenePicture(504105, "610135"),
    ]);
    expect(mocks.reads).toHaveLength(1);
  });

  it("reads the activity again after a minute", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-13T12:00:00.000Z"));

    await readScenePicture(504105, "610135");
    vi.setSystemTime(new Date("2026-11-13T12:00:59.000Z"));
    await readScenePicture(504105, "610135");
    expect(mocks.reads).toHaveLength(1);

    vi.setSystemTime(new Date("2026-11-13T12:01:00.001Z"));
    await readScenePicture(504105, "610135");
    expect(mocks.reads).toHaveLength(2);
  });

  it("reads once more when Kyron refuses a kept link, and keeps every link out of the output", async () => {
    for (const status of [403, 404, 410]) {
      forgetScenePictureLinks();
      mocks.reads.length = 0;
      mocks.activities[504105] = kyronActivity();
      fetchMock.mockClear();

      await readScenePicture(504105, "610135");
      // Kyron's link has expired; a new read gives a new one.
      mocks.activities[504105] = kyronActivity(NEW_LINK);
      fetchMock.mockImplementationOnce(async () => new Response(`Expired: ${LINK}`, { status }));

      const result = await readScenePicture(504105, "610135");

      expect(result, String(status)).toEqual({ bytes: PNG, contentType: "image/png" });
      expect(mocks.reads).toHaveLength(2);
      expect(fetched()).toEqual([LINK, LINK, NEW_LINK]);
    }

    expect(JSON.stringify(mocks.reads)).not.toMatch(SECRETS);
    expect(JSON.stringify(vi.mocked(logEvent).mock.calls)).not.toMatch(SECRETS);
  });

  it("does not read again for a fresh link Kyron refuses, a busy server or a network error", async () => {
    fetchMock.mockImplementationOnce(async () => new Response("denied", { status: 403 }));
    await expectRefusal(readScenePicture(504105, "610135"), "(HTTP 403)");
    expect(mocks.reads).toHaveLength(1);

    fetchMock.mockImplementationOnce(async () => new Response("busy", { status: 503 }));
    await expectRefusal(readScenePicture(504105, "610135"), "(HTTP 503)");
    fetchMock.mockImplementationOnce(async () => {
      throw new TypeError(`fetch failed: ${LINK}`);
    });
    await expectRefusal(readScenePicture(504105, "610135"), "network error or timeout");
    expect(mocks.reads).toHaveLength(1);
  });

  it("gives up after the second refusal", async () => {
    await readScenePicture(504105, "610135");
    fetchMock.mockImplementation(async () => new Response("denied", { status: 403 }));

    await expectRefusal(readScenePicture(504105, "610135"), "(HTTP 403)");
    expect(mocks.reads).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("does not keep a failed read", async () => {
    mocks.activities[504105] = { ...kyronActivity(), id: 504106 };
    await expectRefusal(readScenePicture(504105, "610135"), "unexpected response");

    mocks.activities[504105] = kyronActivity();
    expect(await readScenePicture(504105, "610135")).toEqual({ bytes: PNG, contentType: "image/png" });
    expect(mocks.reads).toHaveLength(2);
  });

  it("drops the oldest activity once it keeps the most it may", async () => {
    let time = 0;
    const cache = createSceneLinkCache({ maxActivities: 2, now: () => time, ttlMs: 1_000 });
    const read = vi.fn(async () => new Map([["1", "https://example.test/p.png"]]));
    const kept = async (activityId: number) => {
      const result = cache.links(activityId, read);

      await result.links;

      return result.reused;
    };

    expect([await kept(1), await kept(2), await kept(2)]).toEqual([false, false, true]);
    // A third activity pushes out the first.
    expect(await kept(3)).toBe(false);
    expect([await kept(3), await kept(1)]).toEqual([true, false]);
    expect(read).toHaveBeenCalledTimes(4);

    time = 1_001;
    expect(await kept(1)).toBe(false);
    expect(read).toHaveBeenCalledTimes(5);
  });

  it("stops sharing a Kyron read that hangs, so Try again reads again", async () => {
    let time = 0;
    const cache = createSceneLinkCache({ now: () => time });
    // Never settles, like a stalled Kyron connection.
    const hung = vi.fn(() => new Promise<Map<string, string>>(() => undefined));
    const read = vi.fn(async () => new Map([["1", "https://example.test/p.png"]]));

    expect(cache.links(7, hung).reused).toBe(false);
    time = 29_999;
    // Still shared while it may yet answer.
    expect(cache.links(7, read).reused).toBe(false);
    expect(read).not.toHaveBeenCalled();

    time = 30_000;
    const fresh = cache.links(7, read);

    expect(fresh.reused).toBe(false);
    expect(await fresh.links).toEqual(new Map([["1", "https://example.test/p.png"]]));
    expect(hung).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    // The new read is kept as usual.
    expect(cache.links(7, read).reused).toBe(true);
  });
});

describe("the scene picture route", () => {
  it("reads an activity once for two of its pictures", async () => {
    const run = await savedRun();

    for (const scene of ["610135", "610140"]) {
      const response = await getScenePictureRoute(request(scenePictureUrl(run.id, "504105", scene)), context(run.id));

      expect(response.status, scene).toBe(200);
    }

    expect(mocks.reads).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("serves a picture of a scene in the run's approval copy, kept private and only ever an image", async () => {
    const run = await savedRun();
    const response = await getScenePictureRoute(request(scenePictureUrl(run.id, "504105", "610135")), context(run.id));

    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG);
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "content-type": "image/png",
      "content-length": String(PNG.byteLength),
      "cache-control": "private, max-age=600",
      "x-content-type-options": "nosniff",
      "content-disposition": "inline",
    });
    expect(JSON.stringify(Object.fromEntries(response.headers))).not.toMatch(SECRETS);
    expect(mocks.reads.map((read) => [read.args, read.purpose])).toEqual([[{ id: 504105 }, "review.view"]]);
  });

  it("refuses scenes that are not in the run's approval copy, or another activity's, without reading Kyron", async () => {
    const run = await savedRun();

    for (const [activityId, sceneId] of [
      // A scene of another activity.
      ["504105", "610150"],
      // An activity the course does not have.
      ["999999", "610135"],
      // A scene without a picture.
      ["504105", "610136"],
    ]) {
      const response = await getScenePictureRoute(request(scenePictureUrl(run.id, activityId, sceneId)), context(run.id));

      expect(response.status, `${activityId}/${sceneId}`).toBe(404);
    }

    expect(mocks.reads).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says when Kyron no longer has the picture the course listed", async () => {
    const run = await savedRun();

    mocks.activities[504106] = { id: 504106, lecture_video: { scenes: [{ id: 610150, scene_image_url: null }] } };

    const response = await getScenePictureRoute(request(scenePictureUrl(run.id, "504106", "610150")), context(run.id));

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { message: "Kyron no longer has a picture for this scene." } });
  });

  it("shows a teammate's run to a User, and refuses a run with no approval copy yet", async () => {
    const run = await savedRun();

    // Users see the team's QA like developers (lib/roles.ts); only Logs is closed to them.
    mocks.user = { id: "someone-else", name: "Other", email: "o@example.com", role: "user" };

    expect((await getScenePictureRoute(request(scenePictureUrl(run.id, "504105", "610135")), context(run.id))).status).toBe(200);

    mocks.user = { id: "owner-1", name: "Tester", email: "t@example.com", role: "admin" };
    mocks.reads.length = 0;
    store.reset();

    const waiting = await savedRun({ approval: false });

    expect(
      (await getScenePictureRoute(request(scenePictureUrl(waiting.id, "504105", "610135")), context(waiting.id))).status,
    ).toBe(404);
    expect(mocks.reads).toEqual([]);
  });

  it("takes the activity and scene as digits only", async () => {
    const run = await savedRun();
    const base = `/api/qa/runs/${run.id}/scene-picture`;

    for (const query of ["", "?activity=504105", "?activity=abc&scene=610135", "?activity=504105&scene=610135;1", "?activity=-1&scene=2"]) {
      expect((await getScenePictureRoute(request(`${base}${query}`), context(run.id))).status, query).toBe(400);
    }

    expect((await getScenePictureRoute(request(scenePictureUrl("not-a-run", "1", "2")), context("not-a-run"))).status).toBe(400);
    expect(mocks.reads).toEqual([]);
  });

  it("answers a refused download with a message that holds no link", async () => {
    const run = await savedRun();

    fetchMock.mockImplementationOnce(async () => picture(SVG, "image/svg+xml"));

    const response = await getScenePictureRoute(request(scenePictureUrl(run.id, "504105", "610135")), context(run.id));
    const text = await response.text();

    expect(response.status).toBe(502);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(text).toContain("not a PNG, JPEG, WebP or GIF image");
    expect(text).not.toMatch(SECRETS);
  });
});

describe("the template background route", () => {
  it("serves the app's own background page once this check applied the template", async () => {
    for (const status of ["applied", "already_applied"] as const) {
      store.reset();

      const run = await savedRun({ videoFormat: format("stevens", status) });
      const response = await getFormatBackgroundRoute(request(formatBackgroundUrl(run.id)), context(run.id));

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/png");
      expect(response.headers.get("cache-control")).toBe("private, max-age=600");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(Buffer.from(await response.arrayBuffer()).equals(await readFormatPage("stevens", "background"))).toBe(true);
    }

    expect(mocks.reads).toEqual([]);
  });

  it("refuses when the template is not in the course from this check", async () => {
    for (const videoFormat of [null, format("cpe", "skipped"), format("cpe", "failed"), { ...format("cpe", "applied"), format: "../../package" }]) {
      store.reset();

      const run = await savedRun({ videoFormat: videoFormat as QaVideoFormatResult | null });

      expect((await getFormatBackgroundRoute(request(formatBackgroundUrl(run.id)), context(run.id))).status).toBe(404);
    }
  });
});

// Kyron's lecture activity: a scene with a picture, one without, and a
// question-video scene with a picture. Each carries signed links.
function kyronActivity(link: string = LINK) {
  return {
    id: 504105,
    name: "What is a PDE?",
    activity_type: "lecture",
    lecture_video: {
      scenes: [
        {
          id: 610135,
          scene_order: 1,
          scene_title: "Order",
          scene_image_url: link,
          scene_thumbnail_url: THUMBNAIL,
          scene_video_url: "https://cdn.kyron.example/signed/v.mp4?sig=VIDEOSECRET",
        },
        { id: 610136, scene_order: 2, scene_title: "No picture", scene_image_url: null, scene_thumbnail_url: THUMBNAIL },
      ],
    },
    question_video: {
      scenes: [{ id: 610140, scene_order: 1, scene_image_url: "https://cdn.kyron.example/signed/q.png?sig=QSECRET" }],
    },
  };
}

function otherKyronActivity() {
  return {
    id: 504106,
    name: "Linear or not?",
    activity_type: "lecture",
    lecture_video: {
      scenes: [{ id: 610150, scene_order: 1, scene_image_url: "https://cdn.kyron.example/signed/o.png?sig=OTHERSECRET" }],
    },
  };
}

function picture(body: Uint8Array, type: string, headers: Record<string, string> = {}): Response {
  return new Response(new Uint8Array(body), { headers: { ...(type ? { "content-type": type } : {}), ...headers } });
}

function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { location } });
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

function request(path: string): NextRequest {
  return new NextRequest(`http://localhost:3000${path}`);
}

function context(id: string) {
  return { params: Promise.resolve({ id }) };
}

function format(name: string, status: QaVideoFormatResult["status"]): QaVideoFormatResult {
  return { format: name as QaVideoFormatResult["format"], status, message: null, at: "2026-11-13T00:00:00.000Z" };
}

function reviewScene(id: string, hasPicture: boolean): KyronReviewScene {
  return {
    id,
    part: "lecture_video",
    partLabel: "Lecture video",
    title: null,
    onScreenText: null,
    narration: "A PDE relates partial derivatives.",
    layout: "image_info",
    avatarStyle: "circular",
    imageFit: null,
    formatPage: null,
    media: { hasPicture, generationFailed: false },
  };
}

// The approval copy: 504105 has 610135 (picture), 610136 (none) and 610140
// (picture); 504106 has 610150 (picture).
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
    presentation: [{ label: "Slide template", value: "Custom background" }],
    sections: [],
    misconceptions: [],
    vocabulary: [],
    activities: [
      activity("504105", [reviewScene("610135", true), reviewScene("610136", false), reviewScene("610140", true)]),
      activity("504106", [reviewScene("610150", true)]),
    ],
  };
}

async function savedRun({
  approval = true,
  videoFormat = null,
}: { approval?: boolean; videoFormat?: QaVideoFormatResult | null } = {}) {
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
  const run = {
    ...createRunRecord({
      createdBy: "Tester",
      lesson,
      rubric,
      snapshotId: snapshot.id,
      source: "kyron_mcp",
      steps: [],
      target: "lesson",
    }),
    stage: "awaiting_approval" as const,
    renderApproval: approval
      ? {
          status: "pending" as const,
          requestedAt: now,
          snapshotId: snapshot.id,
          decidedBy: null,
          decidedAt: null,
          rendersAllowed: 2,
        }
      : null,
    videoFormat,
  };

  await repository.saveRun(run);

  return run;
}
