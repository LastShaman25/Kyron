import { unzipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";

import { videoTopics } from "@/features/template-review/render-view";
import {
  courseName,
  downloadVideosZip,
  formatDownloadSize,
  safeName,
  savedMessage,
  stoppedMessage,
  VideoDownloadError,
  type VideoDownloadProgress,
  type VideoZipPlan,
  videoZipPlan,
  zipContentsNote,
} from "@/features/template-review/video-download";
import type { KyronCourseReview, KyronReviewActivity, KyronReviewScene, QaRenderedVideo } from "@/types/api";

function scene(id: string, part: string, partLabel = "Lecture video"): KyronReviewScene {
  return {
    id,
    part,
    partLabel,
    title: null,
    onScreenText: null,
    narration: "Narration.",
    layout: "image_left",
    avatarStyle: "circular",
    imageFit: null,
    formatPage: null,
    media: { hasPicture: false, generationFailed: false },
  };
}

function activity(id: string, name: string, sectionId: number | null, scenes: KyronReviewScene[], kyronType = "lecture"): KyronReviewActivity {
  return {
    id,
    name,
    kyronType,
    typeLabel: "Lecture",
    sectionId,
    script: null,
    question: null,
    explanation: null,
    modelAnswer: null,
    options: [],
    modelAnswers: [],
    questionBank: [],
    knowledge: [],
    scenes,
  };
}

function section(id: number, position: number, topic: string) {
  return { id, position, topic, objectives: [], understandings: [], essentialQuestions: [] };
}

function review(): KyronCourseReview {
  return {
    lessonFields: [{ label: "Name", value: "Simple Harmonic Motion: Kinematics, Energy, and Spring–Mass Systems" }],
    presentation: [],
    sections: [section(1, 1, "Spring-Mass Kinematics"), section(2, 2, "Energy / Power?")],
    misconceptions: [],
    vocabulary: [],
    activities: [
      activity("101", "Position to Velocity", 1, [scene("1", "lecture_video")]),
      activity(
        "102",
        "What feature of the sinusoidal position function accounts for how velocity varies with position during one cycle?",
        1,
        [scene("2", "lecture_video"), scene("3", "question_video", "Question video")],
      ),
      activity("103", "Energy: kinetic <-> potential", 2, [scene("4", "lecture_video")]),
      activity("104", "Stray asset", null, [scene("5", "activity_question_video", "Activity question video")]),
    ],
  };
}

function video(activityId: string, part: string, status: QaRenderedVideo["status"] = "ready", captionLanguages = ["en"]): QaRenderedVideo {
  return { activityId, part, status, durationSeconds: null, captionLanguages };
}

const VIDEOS = [
  video("101", "lecture_video"),
  video("102", "lecture_video"),
  video("102", "question_video", "ready", []),
  video("103", "lecture_video", "rendering"),
  video("104", "activity_question_video"),
];

function plan(videos = VIDEOS): VideoZipPlan {
  return videoZipPlan(courseName(review()), videoTopics(review(), videos));
}

describe("the ZIP of a course's rendered videos", () => {
  it("names the ZIP after the course and puts each rendered video in its topic's folder, numbered in course order", () => {
    const zip = plan();

    expect(zip.fileName).toBe("Simple Harmonic Motion - Kinematics, Energy, and… - videos.zip");
    expect(zip.left).toBe(1);
    expect(zip.videos.map((entry) => entry.path)).toEqual([
      "1. Spring-Mass Kinematics/01 Video - Position to Velocity",
      // A long name is cut, never the part, so the asset's two videos keep apart.
      "1. Spring-Mass Kinematics/02 Video - What feature of the sinusoidal position function… - Lecture video",
      "1. Spring-Mass Kinematics/03 Video - What feature of the sinusoidal position function… - Question video",
      "Other assets/04 Video - Stray asset",
    ]);
    expect(zip.videos.map((entry) => [entry.activityId, entry.part, entry.captionLanguages])).toEqual([
      ["101", "lecture_video", ["en"]],
      ["102", "lecture_video", ["en"]],
      ["102", "question_video", []],
      ["104", "activity_question_video", ["en"]],
    ]);
    expect(zip.videos[2]?.label).toBe(
      "What feature of the sinusoidal position function accounts for how velocity varies with position during one cycle? · Question video",
    );
  });

  it("keeps every path short enough for Windows and every name unique", () => {
    for (const entry of plan().videos) {
      const [folder, file] = entry.path.split("/");

      expect(folder!.length).toBeLessThanOrEqual(50);
      expect(file!.length).toBeLessThanOrEqual(80);
    }

    const twice = videoZipPlan("Course", [
      ...videoTopics(review(), VIDEOS),
      { key: "copy", title: "Spring-Mass Kinematics", position: 1, items: videoTopics(review(), VIDEOS)[0]!.items },
    ]);

    expect(new Set(twice.videos.map((entry) => entry.path.split("/")[0]))).toEqual(
      new Set(["1. Spring-Mass Kinematics", "Other assets", "1. Spring-Mass Kinematics (2)"]),
    );
  });

  it("makes names Windows and macOS accept", () => {
    expect(safeName("Energy: kinetic <-> potential?", 80, "x")).toBe("Energy - kinetic - potential");
    expect(safeName('Say "hi" / bye\\now|ok*', 80, "x")).toBe("Say 'hi' - bye-now-ok");
    expect(safeName("  ..trailing dots... ", 80, "x")).toBe("trailing dots");
    expect(safeName("con", 80, "x")).toBe("_con");
    expect(safeName("LPT1.txt", 80, "x")).toBe("_LPT1.txt");
    expect(safeName("???", 80, "Fallback")).toBe("Fallback");
    expect(safeName("tab\there\nnew line", 80, "x")).toBe("tab here new line");
    expect(safeName("one two three four five", 12, "x")).toBe("one two…");
    expect(safeName("abcdefghijklmnopqrstuvwxyz", 10, "x")).toBe("abcdefghi…");
  });

  it("says what is in it", () => {
    expect(zipContentsNote(plan())).toBe("The 4 rendered videos (3 with captions), in one ZIP by topic. 1 other is not rendered, so not in it.");
    expect(zipContentsNote(plan(VIDEOS.filter((entry) => entry.status === "ready")))).toBe("All 4 videos (3 with captions), in one ZIP by topic.");
    expect(zipContentsNote(plan([video("101", "lecture_video"), video("103", "lecture_video")]))).toBe("Both videos with captions, in one ZIP by topic.");
    expect(zipContentsNote(plan([video("101", "lecture_video", "ready", [])]))).toBe("The video, in one ZIP by topic.");
    expect(
      zipContentsNote(plan([video("101", "lecture_video", "ready", []), video("103", "lecture_video", "failed"), video("104", "activity_question_video", "missing")])),
    ).toBe("The 1 rendered video, in one ZIP by topic. 2 others are not rendered, so not in it.");
  });

  it("gives sizes as Windows and Finder do", () => {
    expect(formatDownloadSize(300)).toBe("1 KB");
    expect(formatDownloadSize(840 * 1024)).toBe("840 KB");
    expect(formatDownloadSize(13_545_553)).toBe("12.9 MB");
    expect(formatDownloadSize(52 * 1024 * 1024)).toBe("52 MB");
    expect(formatDownloadSize(300 * 1024 * 1024)).toBe("300 MB");
    expect(formatDownloadSize(1.25 * 1024 ** 3)).toBe("1.3 GB");
  });

  it("says what was saved, and why a download stopped", () => {
    const blob = new Blob([new Uint8Array(2 * 1024 * 1024)]);
    const one = plan([video("101", "lecture_video")]);
    const four = plan();

    expect(savedMessage(one, { blob, withoutCaptions: [] }, one)).toBe(
      "Downloaded “Simple Harmonic Motion - Kinematics, Energy, and… - videos.zip” (1 video, 2 MB).",
    );
    expect(savedMessage(four, { blob, withoutCaptions: ["A"] }, four)).toContain(
      "(4 videos, 2 MB). The captions of “A” could not be downloaded, so the ZIP has that video without them.",
    );
    expect(savedMessage(four, { blob, withoutCaptions: ["A", "B"] }, four)).toContain("The captions of 2 videos (“A”, “B”) could not be downloaded");
    // The page's list found more rendered videos after the download.
    expect(savedMessage(one, { blob, withoutCaptions: [] }, four)).toContain("3 more videos are rendered now; download again to include them.");
    expect(savedMessage(one, { blob, withoutCaptions: [] }, plan([video("101", "lecture_video"), video("103", "lecture_video")]))).toContain(
      "1 more video is rendered now; download again to include it.",
    );

    const progress: VideoDownloadProgress = { video: 2, videoCount: 4, bytes: 10, fraction: 0.3 };

    expect(stoppedMessage(plan(), progress, new VideoDownloadError("The connection to the app dropped.", true))).toBe(
      "The download stopped at video 2 of 4 (“What feature of the sinusoidal position function accounts for how velocity varies with position during one cycle? · Lecture video”): The connection to the app dropped. Nothing was saved.",
    );
    expect(stoppedMessage(plan(), null, new Error("Odd"))).toBe("The download stopped: Odd. Nothing was saved.");
  });
});

// A fake app: the video address answers ranges of each video, at most `cap`
// bytes at a time (as the real one answers at most 8 MB), and the captions
// address answers WebVTT.
function fakeApp(
  files: Record<string, Uint8Array>,
  { cap = 600, script = [] as Array<(url: URL) => Response | Error | null> } = {},
) {
  const requests: Array<{ url: URL; range: string | null; init: RequestInit }> = [];
  let call = 0;
  const fetcher = vi.fn(async (input: string, init: RequestInit) => {
    const url = new URL(input, "https://app.test");
    const range = new Headers(init.headers).get("range");

    requests.push({ url, range, init });

    const scripted = script[call++]?.(url) ?? null;

    if (scripted instanceof Error) {
      throw scripted;
    }

    if (scripted) {
      return scripted;
    }

    const key = `${url.searchParams.get("activity")}/${url.searchParams.get("part")}`;

    if (url.pathname.endsWith("/captions")) {
      return new Response(`WEBVTT\n\n00:00.000 --> 00:01.000\n${key} ${url.searchParams.get("lang")}\n`, {
        headers: { "Content-Type": "text/vtt" },
      });
    }

    const bytes = files[key]!;
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(range ?? "")!;
    const start = Number(from);
    const end = Math.min(Number(to), start + cap - 1, bytes.length - 1);

    return new Response(bytes.slice(start, end + 1), {
      status: 206,
      headers: { "Content-Range": `bytes ${start}-${end}/${bytes.length}`, "Content-Type": "video/mp4" },
    });
  });

  return { fetcher, requests };
}

function bytes(length: number, seed: number): Uint8Array {
  return Uint8Array.from({ length }, (_, index) => (index * 31 + seed * 7) % 251);
}

const FILES = {
  "101/lecture_video": bytes(2_500, 1),
  "102/lecture_video": bytes(1_000, 2),
  "102/question_video": bytes(1, 3),
  "104/activity_question_video": bytes(1_999, 4),
};

async function unzipped(blob: Blob) {
  return unzipSync(new Uint8Array(await blob.arrayBuffer()));
}

describe("downloading the videos as one ZIP", () => {
  it("downloads every video in pieces through the app, with its captions, into the ZIP", async () => {
    const { fetcher, requests } = fakeApp(FILES);
    const progress: VideoDownloadProgress[] = [];
    const zip = await downloadVideosZip({
      runId: "run-1",
      render: 2,
      plan: plan(),
      fetcher,
      pieceBytes: 1_000,
      pause: async () => undefined,
      onProgress: (entry) => progress.push(entry),
    });
    const files = await unzipped(zip.blob);
    const paths = plan().videos.map((entry) => entry.path);

    expect(zip.blob.type).toBe("application/zip");
    expect(zip.withoutCaptions).toEqual([]);
    expect(Object.keys(files)).toEqual([
      `${paths[0]}.mp4`,
      `${paths[0]}.en.vtt`,
      `${paths[1]}.mp4`,
      `${paths[1]}.en.vtt`,
      `${paths[2]}.mp4`,
      `${paths[3]}.mp4`,
      `${paths[3]}.en.vtt`,
    ]);
    expect(files[`${paths[0]}.mp4`]).toEqual(FILES["101/lecture_video"]);
    expect(files[`${paths[1]}.mp4`]).toEqual(FILES["102/lecture_video"]);
    expect(files[`${paths[2]}.mp4`]).toEqual(FILES["102/question_video"]);
    expect(files[`${paths[3]}.mp4`]).toEqual(FILES["104/activity_question_video"]);
    expect(new TextDecoder().decode(files[`${paths[3]}.en.vtt`])).toContain("104/activity_question_video en");

    // The answers carry at most 600 bytes, so the next piece starts where the last one ended.
    expect(requests.filter((entry) => entry.url.searchParams.get("activity") === "101").map((entry) => entry.range)).toEqual([
      "bytes=0-999",
      "bytes=600-1599",
      "bytes=1200-2199",
      "bytes=1800-2799",
      "bytes=2400-3399",
      null,
    ]);
    expect(requests.every((entry) => entry.url.pathname.startsWith("/api/qa/runs/run-1/rendered-videos/"))).toBe(true);
    expect(requests.every((entry) => entry.url.searchParams.get("render") === "2")).toBe(true);
    expect(requests.every((entry) => entry.init.cache === "no-store" && entry.init.credentials === "same-origin")).toBe(true);

    expect(progress.at(-1)).toEqual({ video: 4, videoCount: 4, bytes: 5_500, fraction: 1 });
    expect(progress.map((entry) => entry.fraction)).toEqual([...progress.map((entry) => entry.fraction)].sort((a, b) => a - b));
  });

  it("tries a piece again when the app is busy or the connection drops, then goes on", async () => {
    const busy = () => Response.json({ error: { message: "Kyron is busy.", retryable: true } }, { status: 503 });
    const { fetcher } = fakeApp(FILES, { script: [busy, () => new TypeError("Failed to fetch")] });
    const waits: number[] = [];
    const pause = async (ms: number) => {
      waits.push(ms);
    };
    const zip = await downloadVideosZip({ runId: "r", render: 1, plan: plan(), fetcher, pause, pieceBytes: 1_000 });

    expect(waits).toEqual([1_000, 3_000]);
    expect((await unzipped(zip.blob))[`${plan().videos[0]!.path}.mp4`]).toEqual(FILES["101/lecture_video"]);
  });

  it("stops with the app's own message when a video cannot be downloaded", async () => {
    const gone = () =>
      Response.json(
        { error: { message: "These videos were rendered again since this page loaded. Reload the page to see the new ones.", retryable: false } },
        { status: 404 },
      );
    const { fetcher } = fakeApp(FILES, { script: [gone] });
    const pause = vi.fn(async () => undefined);

    await expect(downloadVideosZip({ runId: "r", render: 1, plan: plan(), fetcher, pause })).rejects.toThrow(
      "These videos were rendered again since this page loaded.",
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(pause).not.toHaveBeenCalled();
  });

  it("does not try again what the app says will not pass", async () => {
    const notVideo = () => Response.json({ error: { message: "Kyron's video is not an MP4 file.", retryable: false } }, { status: 502 });
    const { fetcher } = fakeApp(FILES, { script: [notVideo] });

    await expect(
      downloadVideosZip({ runId: "r", render: 1, plan: plan(), fetcher, pause: async () => undefined }),
    ).rejects.toMatchObject({ message: "Kyron's video is not an MP4 file.", retryable: false });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("gives up on a piece after three tries", async () => {
    const failing = () => new Response("<html>Bad gateway</html>", { status: 502 });
    const { fetcher } = fakeApp(FILES, { script: [failing, failing, failing] });

    await expect(
      downloadVideosZip({ runId: "r", render: 1, plan: plan(), fetcher, pause: async () => undefined }),
    ).rejects.toMatchObject({ name: "VideoDownloadError", message: "The video could not be downloaded.", retryable: true });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("refuses a piece that is not the one asked for, or is cut short", async () => {
    const wrongStart = () => new Response(new Uint8Array(10), { status: 206, headers: { "Content-Range": "bytes 5-14/2500" } });
    const short = () => new Response(new Uint8Array(3), { status: 206, headers: { "Content-Range": "bytes 0-9/2500" } });
    const { fetcher } = fakeApp(FILES, { script: [wrongStart, short, wrongStart] });

    await expect(
      downloadVideosZip({ runId: "r", render: 1, plan: plan(), fetcher, pause: async () => undefined }),
    ).rejects.toThrow("The app sent a different part of the video than the one asked for.");
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("refuses a later piece that gives the video another size", async () => {
    const resized = () => new Response(new Uint8Array(400), { status: 206, headers: { "Content-Range": "bytes 600-999/9999" } });
    const { fetcher } = fakeApp(FILES, { script: [() => null, resized, resized, resized] });

    await expect(
      downloadVideosZip({ runId: "r", render: 1, plan: plan(), fetcher, pause: async () => undefined, pieceBytes: 1_000 }),
    ).rejects.toThrow("The app sent a different part of the video than the one asked for.");
  });

  it("takes a whole video sent at once for its first piece", async () => {
    const whole = () => new Response(FILES["101/lecture_video"].slice(), { status: 200, headers: { "Content-Type": "video/mp4" } });
    const { fetcher } = fakeApp(FILES, { script: [whole] });
    const zip = await downloadVideosZip({ runId: "r", render: 1, plan: plan(), fetcher, pause: async () => undefined });

    expect((await unzipped(zip.blob))[`${plan().videos[0]!.path}.mp4`]).toEqual(FILES["101/lecture_video"]);
  });

  it("leaves out captions that cannot be downloaded, and says whose", async () => {
    const missing = (url: URL) =>
      url.pathname.endsWith("/captions") ? Response.json({ error: { message: "No captions.", retryable: false } }, { status: 404 }) : null;
    const { fetcher } = fakeApp(FILES, { script: Array.from({ length: 20 }, () => missing) });
    const zip = await downloadVideosZip({ runId: "r", render: 1, plan: plan(), fetcher, pause: async () => undefined });
    const names = Object.keys(await unzipped(zip.blob));

    expect(names.filter((name) => name.endsWith(".vtt"))).toEqual([]);
    expect(names.filter((name) => name.endsWith(".mp4"))).toHaveLength(4);
    expect(zip.withoutCaptions).toEqual([
      "Position to Velocity",
      "What feature of the sinusoidal position function accounts for how velocity varies with position during one cycle? · Lecture video",
      "Stray asset",
    ]);
  });

  it("stops at once when cancelled, without asking for more", async () => {
    const controller = new AbortController();
    const { fetcher } = fakeApp(FILES, {
      script: [
        () => null,
        () => {
          controller.abort();
          return new DOMException("The operation was aborted.", "AbortError") as unknown as Error;
        },
      ],
    });

    await expect(
      downloadVideosZip({ runId: "r", render: 1, plan: plan(), fetcher, pieceBytes: 1_000, signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("stops while waiting to try again when cancelled", async () => {
    const controller = new AbortController();
    const busy = () => {
      setTimeout(() => controller.abort(), 20);
      return new Response(null, { status: 503 });
    };
    const { fetcher } = fakeApp(FILES, { script: [busy] });

    await expect(
      downloadVideosZip({ runId: "r", render: 1, plan: plan(), fetcher, signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
