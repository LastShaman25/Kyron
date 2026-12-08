import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  writes: [] as Array<{ name: string; args: Record<string, unknown> }>,
  writeError: null as Error | null,
  // Thrown by the next write only.
  writeErrorOnce: null as Error | null,
  access: "write" as "write" | "read_only" | "not_connected",
  // Kyron's publish check, and render state laid over the fixture activities.
  validation: [] as unknown[],
  render: {} as Record<string, { status?: string; videos?: Record<string, string | null> }>,
  // Kyron's REST draft status.
  restStatus: { status: "done", status_message: "" },
  restReads: 0,
  reads: [] as string[],
  // The purpose each read-only session was opened with, in order.
  readPurposes: [] as unknown[],
  // The activities read in full, in order.
  activityReads: [] as number[],
  // A read tool that fails, with this error.
  failRead: null as { name: string; error: Error } | null,
  // Laid over the fixture lesson, and extra lecture scenes per activity.
  lessonPatch: {} as Record<string, unknown>,
  extraScenes: {} as Record<string, Array<Record<string, unknown>>>,
  // Activity types laid over the listed activities.
  activityTypes: {} as Record<string, string>,
  // Kyron's answer to list_scene_layout_previews; null gives the
  // custom-background theme's five layouts.
  layoutPreviews: null as unknown,
}));

// The custom-background theme's layouts as Kyron lists them (Dec 7, 2026),
// each preview carrying a signed link that must never be kept.
const THEME_PREVIEWS = [
  ["text_left", "Text Left"],
  ["text_center", "Centered Text"],
  ["text_bottom", "Text Bottom"],
  ["image_left", "Image Left"],
  ["image_full", "Full Image"],
].map(([layout_name, label]) => ({
  layout_name,
  label,
  html: `<body style="background-image: url('https://signed.example/preview/${layout_name}?token=secret')"></body>`,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/server/drafts/workspaces/repository", () => ({
  getDraftWorkspaceById: vi.fn(),
  updateDraftWorkspace: vi.fn(),
}));
vi.mock("@/server/kyron/client", () => ({
  getKyronLessonCollection: async () => {
    mocks.restReads += 1;

    return mocks.restStatus;
  },
}));
vi.mock("@/server/kyron-mcp/service", async () => {
  const fixture = (await import("./fixtures/kyron-lesson-23930.json")).default as Record<string, unknown> & {
    activities: Record<string, Record<string, unknown>>;
    activityList: Array<{ id: number }>;
  };
  const withRender = (activity: Record<string, unknown>) => {
    const render = mocks.render[String(activity.id)];

    if (!render) {
      return activity;
    }

    const copy: Record<string, unknown> = { ...activity, ...(render.status ? { status: render.status } : {}) };

    for (const [part, status] of Object.entries(render.videos ?? {})) {
      copy[part] = { ...(activity[part] as Record<string, unknown>), video_status: status };
    }

    return copy;
  };
  const read = async (name: string, args: Record<string, unknown>) => {
    mocks.reads.push(name);

    if (name === "get_lesson_activity") {
      mocks.activityReads.push(Number(args.id));
    }

    if (mocks.failRead?.name === name) {
      throw mocks.failRead.error;
    }

    switch (name) {
      case "get_lesson_collection":
        return fixture.collection;
      case "get_lesson":
        return { ...(fixture.lesson as Record<string, unknown>), ...mocks.lessonPatch };
      case "list_lesson_sections":
        return fixture.sections;
      case "list_lesson_activities":
        return fixture.activityList
          .filter((item) => String(item.id) in fixture.activities)
          .map((item) => ({
            ...item,
            ...(mocks.activityTypes[String(item.id)] ? { activity_type: mocks.activityTypes[String(item.id)] } : {}),
            ...(mocks.render[String(item.id)]?.status ? { status: mocks.render[String(item.id)].status } : {}),
          }));
      case "get_lesson_activity": {
        const activity = withRender(fixture.activities[String(args.id)]);
        const extra = mocks.extraScenes[String(args.id)];
        const lecture = activity.lecture_video as Record<string, unknown> | undefined;

        return extra && lecture
          ? { ...activity, lecture_video: { ...lecture, scenes: [...(lecture.scenes as unknown[]), ...extra] } }
          : activity;
      }
      case "validate_lesson":
        return mocks.validation;
      case "list_vocabulary_items":
        return fixture.vocabulary;
      case "get_lesson_lock_version":
        return { lock_version: 7 };
      case "list_scene_layout_previews":
        return mocks.layoutPreviews ?? THEME_PREVIEWS;
      default:
        throw new Error(`Unexpected read ${name}`);
    }
  };
  const write = async (name: string, args: Record<string, unknown>) => {
    if (mocks.writeError) {
      throw mocks.writeError;
    }

    if (mocks.writeErrorOnce) {
      const error = mocks.writeErrorOnce;

      mocks.writeErrorOnce = null;
      throw error;
    }

    mocks.writes.push({ name, args });

    if (name === "create_direct_upload") {
      const n = mocks.writes.filter((write) => write.name === "create_direct_upload").length;

      return {
        signed_id: `signed-${n}`,
        direct_upload: { url: `https://uploads.example/${n}`, headers: { "Content-MD5": args.checksum } },
      };
    }

    return {};
  };

  return {
    withKyronReader: async (run: (reader: typeof read) => unknown, purpose?: string) => {
      mocks.readPurposes.push(purpose);

      return run(read);
    },
    withKyronWriter: async (run: (session: { read: typeof read; write: typeof write }) => unknown) => run({ read, write }),
    kyronAccess: async () => mocks.access,
  };
});

import { KyronMcpError } from "@/server/kyron-mcp/errors";
import { ContentConflictError, RenderNotSentError } from "@/server/qa/content-errors";
import { resolveContentSource, videoOffReason } from "@/server/qa/content-sources";
import { evaluateAssessment } from "@/server/qa/evaluators/assessment";
import {
  buildActivityUpdate,
  captionText,
  mapKyronLesson,
  parseActivity,
  applyKyronVideoFormat,
  FORMAT_CLOSING_TITLE,
  FORMAT_OPENING_TITLE,
  parseKyronLessonData,
  readKyronBuildProblems,
  readKyronLessonData,
  readKyronLessonRecords,
  readKyronRenderStatus,
  requestKyronRender,
  requestScenePictureRedraw,
  writeKyronField,
} from "@/server/qa/kyron-lesson";
import { buildSnapshot, hashPacket, reviewFingerprint } from "@/server/qa/snapshot";
import type { QaLesson, QaRubricPack } from "@/types/api";

import fixture from "./fixtures/kyron-lesson-23930.json";

beforeEach(() => {
  mocks.writes.length = 0;
  mocks.writeError = null;
  mocks.writeErrorOnce = null;
  mocks.access = "write";
  mocks.validation = [];
  mocks.render = {};
  mocks.restStatus = { status: "done", status_message: "" };
  mocks.restReads = 0;
  mocks.reads = [];
  mocks.readPurposes = [];
  mocks.activityReads = [];
  mocks.failRead = null;
  mocks.lessonPatch = {};
  mocks.extraScenes = {};
  mocks.activityTypes = {};
  mocks.layoutPreviews = null;
});

afterEach(() => {
  delete process.env.QA_KYRON_WRITES;
  delete process.env.QA_KYRON_VIDEO;
});

describe("reading a Kyron lesson", () => {
  it("maps the lesson, scenes, conversations and vocabulary into the QA snapshot", async () => {
    const packet = mapKyronLesson(await readKyronLessonData(14826));
    const [intro, lecture, conversation, vocabulary] = packet.activities;

    expect(packet.lesson).toMatchObject({
      title: "[QA Test] Introduction to PDEs - MIT 18.152 Class 1",
      durationSeconds: 900,
      learningObjectives: ["Given representative partial differential equations, classify each equation by its order and linearity."],
    });
    expect(packet.activities.map((activity) => activity.type)).toEqual(["instruction", "instruction", "conversation", "other"]);
    expect(intro.id).toBe("504101");
    expect(lecture.narration).toMatch(/^Now shift from order to the other classification feature/);
    expect(lecture.scenes).toHaveLength(4);
    expect(lecture.scenes?.[0]).toMatchObject({ part: "lecture_video", title: "Linearity vs Order" });
    expect(lecture.readOnlyFields).toEqual(["narration", "onScreenText"]);
    expect(conversation.question).toMatchObject({ options: [], answerKey: [] });
    expect(conversation.question?.prompt).toContain("still linear");
    expect(conversation.question?.rationale).toContain("linear");
    expect(conversation.tutorGuidance).toContain("Misconceptions to address");
    expect(vocabulary.terms?.some((term) => term.term.includes("black"))).toBe(true);
    expect(JSON.stringify(packet)).not.toMatch(/https?:\/\/|<p>/);
  });

  it("treats a lesson without multiple-choice questions as not applicable for assessment", async () => {
    const packet = mapKyronLesson(await readKyronLessonData(14826));
    const snapshot = buildSnapshot({ createdBy: "t", lessonId: "l", packet: { ...packet, references: [] }, source: "kyron_mcp" });
    const output = await evaluateAssessment({ snapshot, rubric: {} as QaRubricPack, activityIds: null });

    expect(output.checks.map((check) => check.status)).toEqual(["not_applicable", "not_applicable"]);
    expect(output.usage).toEqual([]);
  });
});

describe("one read for QA's packet and the course review", () => {
  // QA's content hash of this fixture, computed with the read as it was
  // before the split (Nov 13, 2026). It must not move: a pending approval is
  // refused when the hash differs, and each refusal starts a new QA run.
  const HASH_BEFORE_SPLIT = "78ec63978768db617c3d92376bf1e8336b4fdb1d2af564ea53b5f35204cc45bc";
  const lesson = { title: "[QA Test] PDEs", kyronLessonId: 14826 } as QaLesson;

  it("keeps QA's packet and content hash exactly as before the split", async () => {
    const packet = { ...mapKyronLesson(await readKyronLessonData(14826)), references: [] };
    const split = { ...mapKyronLesson(parseKyronLessonData(await readKyronLessonRecords(14826))), references: [] };

    expect(split).toEqual(packet);
    expect(hashPacket(packet)).toBe(HASH_BEFORE_SPLIT);
  });

  it("calls the same read-only tools in the same order", async () => {
    await readKyronLessonRecords(14826);

    expect(mocks.reads).toEqual([
      "get_lesson_collection",
      "get_lesson",
      "list_lesson_sections",
      "list_lesson_activities",
      "get_lesson_activity",
      "get_lesson_activity",
      "get_lesson_activity",
      "list_vocabulary_items",
      // Then the theme's layouts, asked of the first scene.
      "list_scene_layout_previews",
    ]);
    expect(mocks.activityReads).toEqual([504101, 504105, 504106]);
    expect(mocks.writes).toEqual([]);
  });

  it("keeps only the names and labels of the theme's layouts, outside the review's fingerprint", async () => {
    const records = await readKyronLessonRecords(14826);
    const review = (await (await resolveContentSource("kyron_mcp", lesson)).readLesson(lesson)).review!;

    expect(records.themeLayouts?.map((layout) => layout.name)).toEqual([
      "text_left",
      "text_center",
      "text_bottom",
      "image_left",
      "image_full",
    ]);
    expect(review.themeLayouts).toContainEqual({ name: "image_full", label: "Full Image" });
    expect(JSON.stringify(review)).not.toMatch(/https?:|token|<body/);
    // A review kept before the layouts were read keeps its fingerprint.
    expect(reviewFingerprint(review)).toBe(reviewFingerprint({ ...review, themeLayouts: undefined }));
    delete review.themeLayouts;
    expect(reviewFingerprint(review)).toBe(reviewFingerprint({ ...review, themeLayouts: [{ name: "x", label: "X" }] }));
  });

  it("leaves the theme's layouts unknown only when Kyron does not let QA ask or does not say", async () => {
    // A hiccup fails the read, so it is retried rather than skipping the checks.
    mocks.failRead = { name: "list_scene_layout_previews", error: new KyronMcpError("KYRON_MCP_UNAVAILABLE", "Kyron MCP timed out.", true) };
    await expect(readKyronLessonRecords(14826)).rejects.toThrow("timed out");

    mocks.failRead = {
      name: "list_scene_layout_previews",
      error: new KyronMcpError("KYRON_MCP_TOOL_NOT_ALLOWED", 'QA does not call the Kyron tool "list_scene_layout_previews" (not read-only).'),
    };
    await expect(readKyronLessonRecords(14826)).resolves.toMatchObject({ themeLayouts: null });

    mocks.failRead = null;
    mocks.layoutPreviews = { error: "no such scene" };
    await expect(readKyronLessonRecords(14826)).resolves.toMatchObject({ themeLayouts: null });

    mocks.reads = [];
    await readKyronLessonData(14826);
    expect(mocks.reads).not.toContain("list_scene_layout_previews");
  });

  it("returns the review with QA's packet from one read, outside QA's hash", async () => {
    const packet = await (await resolveContentSource("kyron_mcp", lesson)).readLesson(lesson);
    const snapshot = buildSnapshot({ createdBy: "t", lessonId: "l", packet, source: "kyron_mcp" });

    expect(mocks.reads.filter((name) => name === "get_lesson_collection")).toHaveLength(1);
    expect(packet.review?.activities.map((activity) => activity.id)).toEqual(["504101", "504105", "504106"]);
    expect(snapshot.contentHash).toBe(HASH_BEFORE_SPLIT);
    expect(snapshot.review).toEqual(packet.review);
    expect(snapshot.reviewHash).toBe(reviewFingerprint(packet.review!));
    expect(JSON.stringify(snapshot)).not.toMatch(/https?:|link removed/);
  });

  it("labels the read as a course review read when a person's review asked for it", async () => {
    const source = await resolveContentSource("kyron_mcp", lesson);
    const forQa = await source.readLesson(lesson);
    const forReview = await source.readLesson(lesson, { forReview: true });

    expect(mocks.readPurposes).toEqual(["qa.read", "review.view"]);
    expect(forReview).toEqual(forQa);
  });

  it("refuses the same malformed responses as before", async () => {
    const records = await readKyronLessonRecords(14826);

    expect(() => parseKyronLessonData({ ...records, vocabulary: { items: [] } })).toThrow(/vocabulary list is missing/);
    expect(() => parseKyronLessonData({ ...records, activities: [{ name: "no id" }] })).toThrow(/activity has no id/);
    expect(() => parseKyronLessonData({ ...records, collection: { id: 14826 } })).toThrow(/draft 14826 has no draft lesson/);
  });

  it("keeps the format's pages in the review, labelled, while QA's copy leaves them out", async () => {
    mocks.extraScenes = { "504101": [{ id: 3, scene_order: -1, scene_title: FORMAT_OPENING_TITLE, scene_narration: "Welcome." }] };

    const packet = await (await resolveContentSource("kyron_mcp", lesson)).readLesson(lesson);
    const intro = packet.review?.activities.find((activity) => activity.id === "504101");

    expect(intro?.scenes[0]).toMatchObject({ title: FORMAT_OPENING_TITLE, formatPage: "opening", narration: "Welcome." });
    expect(packet.activities.find((activity) => activity.id === "504101")?.scenes?.map((scene) => scene.title)).not.toContain(
      FORMAT_OPENING_TITLE,
    );
  });
});

describe("writing to Kyron", () => {
  const lecture = parseActivity(fixture.activities["504105"]);
  const conversation = parseActivity(fixture.activities["504106"]);
  const firstScene = lecture.scenes[0];

  it("writes scene narration as stored HTML and keeps the lecture script in step", () => {
    const update = buildActivityUpdate(lecture, `scenes.${firstScene.id}.narration`, "Linearity is the second feature.");

    expect(update.lecture_video).toEqual({
      scenes: [{ id: Number(firstScene.id), scene_narration: "<p>Linearity is the second feature.</p>" }],
    });
    expect(update.content).toContain("Linearity is the second feature.");
    expect(update.content).not.toContain(firstScene.narration);
    expect(update).not.toHaveProperty("generate_video");
  });

  it("keeps bullet formatting for on-screen text and maps conversation fields", () => {
    const bulleted = lecture.scenes.find((scene) => /<li[\s>]/.test(scene.rawText));

    if (bulleted) {
      const update = buildActivityUpdate(lecture, `scenes.${bulleted.id}.onScreenText`, "- First point\n- Second point");

      expect(JSON.stringify(update)).toContain("<ul><li>First point</li><li>Second point</li></ul>");
    }

    expect(buildActivityUpdate(conversation, "question.prompt", "New question?")).toEqual({ question: "New question?" });
    expect(buildActivityUpdate(conversation, "question.rationale", "New answer.")).toEqual({ answer: "New answer." });
    expect(() => buildActivityUpdate(lecture, "narration", "x")).toThrow(/scene by scene/);
    expect(() => buildActivityUpdate(conversation, "tutorGuidance", "x")).toThrow(/cannot be written/);
  });

  it("sends every edit with the lesson's lock version and turns a refusal into a conflict", async () => {
    await writeKyronField(14826, "504105", `scenes.${firstScene.id}.title`, "Order versus linearity");
    await writeKyronField(14826, "vocabulary", "vocabulary.209582.definition", "Not covered in this lesson.");
    await writeKyronField(14826, "", "lesson.audience", "Engineers new to PDEs");

    expect(mocks.writes.map((write) => write.name)).toEqual([
      "update_lesson_activity",
      "update_vocabulary_item",
      "update_lesson",
    ]);
    expect(mocks.writes[0].args).toMatchObject({ id: 504105, lesson_lock_version: 7 });
    expect(mocks.writes[1].args).toEqual({ id: 209582, definition: "Not covered in this lesson." });
    expect(mocks.writes[2].args).toEqual({ id: 23930, audience: "Engineers new to PDEs", lesson_lock_version: 7 });

    mocks.writeError = new KyronMcpError("KYRON_INVALID_RESPONSE", "Kyron update_lesson_activity failed: 409 Conflict");

    await expect(writeKyronField(14826, "504106", "question.prompt", "x")).rejects.toBeInstanceOf(ContentConflictError);
  });

  it("reads captions as plain text", () => {
    expect(captionText("WEBVTT\n\n1\n00:00:00.000 --> 00:00:02.000\n<v Marcus>Now shift</v>\n\n2\n00:00:02.000 --> 00:00:04.000\nfrom order.")).toBe(
      "Now shift from order.",
    );
  });
});

describe("reading Kyron's render status", () => {
  // Draft 14826 as Kyron reported it after its first render (Nov 11, 2026):
  // the publish check was clear, the Introduction's video was "error", the
  // other videos "ok", and the conversations' wait videos never rendered.
  const afterFirstRender = () => {
    mocks.validation = [];
    mocks.render = {
      "504101": { status: "error", videos: { lecture_video: "error" } },
      "504105": { status: "ok", videos: { lecture_video: "ok" } },
      "504106": { status: "ok", videos: { question_video: "ok", wait_video: null } },
    };
  };
  const missing = (activityIds: number[], name = "Some videos are missing") => ({ name, activity_ids: activityIds });
  const memory = (staleFailures: number[] = [], sawRendering = false, staleWaits = 0) => ({ staleFailures, sawRendering, staleWaits });
  const renderStatus = async (staleFailures: number[] = []) => (await readKyronRenderStatus(14826, memory(staleFailures))).status;

  it("reports the Introduction as failed even though the publish check is clear", async () => {
    afterFirstRender();

    expect(await renderStatus()).toEqual({
      status: "failed",
      message: 'Kyron could not render the video for "Introduction".',
      activityIds: [504101],
    });
  });

  it("adds the reason from Kyron's draft status when it names the scene", async () => {
    afterFirstRender();
    mocks.restStatus = { status: "error", status_message: "Could not start avatar video generation for scene 611410" };
    process.env.QA_KYRON_VIDEO = "all";

    const source = await resolveContentSource("kyron_mcp", { title: "[QA Test] PDEs", kyronLessonId: 14826 } as QaLesson);

    expect(await source.getVideoStatus({ title: "[QA Test] PDEs", kyronLessonId: 14826 } as QaLesson, "")).toEqual({
      status: "failed",
      message:
        'Kyron could not render the video for "Introduction". Kyron says: "Could not start avatar video generation for scene 611410".',
      activityIds: ["504101"],
      pollState: { staleFailures: [], sawRendering: false, staleWaits: 0, checksSinceFull: 0, renderingIds: [] },
    });
  });

  describe("re-rendering after a failed video", () => {
    it("records the videos already in error just before the request", async () => {
      afterFirstRender();

      const source = await resolveContentSource("kyron_mcp", { title: "[QA Test] PDEs", kyronLessonId: 14826 } as QaLesson);

      expect(await source.readVideoBaseline?.({ title: "[QA Test] PDEs", kyronLessonId: 14826 } as QaLesson)).toEqual({
        staleFailures: ["504101"],
      });
    });

    it("keeps waiting on the old error instead of reporting it as this render's", async () => {
      // The other videos finished; the Introduction still shows the old error.
      afterFirstRender();
      mocks.validation = [missing([504101])];

      expect(await readKyronRenderStatus(14826, memory([504101], true, 3))).toEqual({
        status: { status: "pending", inProgress: false, detail: '"Introduction" still showed the error from before this render.' },
        memory: { ...memory([504101], true, 4), renderingIds: [] },
      });

      // Kyron's own "failed" problem about that same video waits too.
      mocks.validation = [missing([504101], "Some videos failed to render")];

      expect(await renderStatus([504101])).toMatchObject({ status: "pending", inProgress: false });
    });

    it("stops waiting on an old error a while after everything else finished", async () => {
      afterFirstRender();

      // 5 minutes after the other videos were seen rendering, 20 when none were.
      expect(await readKyronRenderStatus(14826, memory([504101], true, 9))).toMatchObject({
        status: { status: "failed", message: 'Kyron still shows an error for "Introduction" after this render.' },
      });
      expect(await readKyronRenderStatus(14826, memory([504101], false, 9))).toMatchObject({ status: { status: "pending" } });
      expect(await readKyronRenderStatus(14826, memory([504101], false, 39))).toMatchObject({ status: { status: "failed" } });
    });

    it("reports a new failure at once, with the video still showing its old error", async () => {
      afterFirstRender();
      mocks.render["504105"] = { videos: { lecture_video: "error" } };

      expect(await renderStatus([504101])).toEqual({
        status: "failed",
        message: 'Kyron could not render the videos for "Introduction" and "Linearity in PDEs".',
        activityIds: [504101, 504105],
      });
    });

    it("counts an error again once the video was seen rendering", async () => {
      afterFirstRender();
      mocks.render["504101"] = { status: "error", videos: { lecture_video: null } };

      // Seen rendering again: no longer an old error.
      expect(await readKyronRenderStatus(14826, memory([504101]))).toMatchObject({
        status: { status: "done" },
        memory: { staleFailures: [] },
      });

      mocks.render["504101"] = { status: "error", videos: { lecture_video: "error" } };

      expect(await renderStatus([])).toMatchObject({ status: "failed" });
    });

    it("drops an old error once Kyron's list shows the video rendering again, then counts a new one", async () => {
      afterFirstRender();
      // Re-render started: Kyron cleared the Introduction's status and lists videos as missing.
      mocks.render["504101"] = { status: "ok", videos: { lecture_video: "error" } };
      mocks.validation = [missing([504101, 504105])];

      const first = await readKyronRenderStatus(14826, memory([504101]));

      expect(first).toEqual({ status: { status: "pending", inProgress: true }, memory: { ...memory([], true, 0), renderingIds: [] } });

      // It fails again: this render's failure, named as such.
      mocks.render["504101"] = { status: "error", videos: { lecture_video: "error" } };
      mocks.validation = [];

      expect((await readKyronRenderStatus(14826, first.memory)).status).toEqual({
        status: "failed",
        message: 'Kyron could not render the video for "Introduction".',
        activityIds: [504101],
      });
    });

    it("does not wait on an activity in error whose videos are fine", async () => {
      afterFirstRender();
      mocks.render["504101"] = { videos: { lecture_video: "ok" } };
      mocks.render["504106"] = { status: "error", videos: { question_video: "ok", wait_video: null } };

      expect(await renderStatus([504106])).toEqual({ status: "done" });
    });

    it("judges a video by its own status while its activity still says error", async () => {
      afterFirstRender();
      mocks.render["504101"] = { status: "error", videos: { lecture_video: "ok" } };

      expect(await renderStatus()).toEqual({ status: "done" });

      // Rendering again, listed as missing: not a failure.
      mocks.render["504101"] = { status: "error", videos: { lecture_video: null } };
      mocks.validation = [missing([504101])];

      expect(await renderStatus()).toEqual({ status: "pending", inProgress: true });
    });
  });

  it("is still rendering while the publish check lists videos that have not failed", async () => {
    // The previous render's error is still showing on the Introduction.
    afterFirstRender();
    mocks.validation = [missing([504101, 504105]), missing([504106], "Some invisible avatar videos are missing")];

    expect(await renderStatus()).toEqual({ status: "pending", inProgress: true });
    // While rendering, only the activity in error is read in full.
    expect(mocks.reads.filter((name) => name === "get_lesson_activity")).toHaveLength(1);
  });

  it("is done when every narrated video is ready and wait videos were never rendered", async () => {
    mocks.render = {
      "504101": { videos: { lecture_video: "ok" } },
      "504105": { videos: { lecture_video: "ok" } },
      "504106": { videos: { question_video: "ok", wait_video: null } },
    };

    expect(await renderStatus()).toEqual({ status: "done" });
  });

  it("fails instead of waiting an hour when only failed videos are still listed as missing", async () => {
    afterFirstRender();
    mocks.validation = [missing([504101])];

    expect(await renderStatus()).toMatchObject({ status: "failed", message: expect.stringContaining('"Introduction"') });
  });

  it("fails when the publish check itself reports a failed video", async () => {
    mocks.validation = [missing([504105], "Some videos failed to render")];

    expect(await renderStatus()).toEqual({
      status: "failed",
      message: 'Kyron could not render the video for "Linearity in PDEs".',
      activityIds: [504105],
    });
  });

  it("ignores an error on a wait video, which has no narration and is never rendered", async () => {
    mocks.render = {
      "504101": { videos: { lecture_video: "ok" } },
      "504105": { videos: { lecture_video: "ok" } },
      "504106": { videos: { question_video: "ok", wait_video: "error" } },
    };

    expect(await renderStatus()).toEqual({ status: "done" });
  });

  it("waits on a video status it does not know, and names several failures briefly", async () => {
    mocks.render = { "504105": { videos: { lecture_video: "processing" } } };

    expect(await renderStatus()).toEqual({ status: "pending", inProgress: true });

    mocks.render = {
      "504101": { videos: { lecture_video: "error" } },
      "504105": { videos: { lecture_video: "failed" } },
      "504106": { status: "error", videos: { question_video: "Error" } },
    };

    expect(await renderStatus()).toEqual({
      status: "failed",
      message: 'Kyron could not render the videos for "Introduction", "Linearity in PDEs" and "Why is the equation u_t = a(x)u_{xx} + b(x)u still linear,…".',
      activityIds: [504101, 504105, 504106],
    });
  });

  // While the publish check is clear, the checks between full ones read only
  // what needs a look, so a render costs Kyron fewer calls.
  describe("light checks", () => {
    const light = (base: ReturnType<typeof memory>, checksSinceFull = 0, renderingIds: number[] = []) => ({
      ...base,
      checksSinceFull,
      renderingIds,
    });
    const lesson = { title: "[QA Test] PDEs", kyronLessonId: 14826 } as QaLesson;
    const everyActivity = [504101, 504105, 504106];

    it("reads in full only the activity still showing its old error", async () => {
      afterFirstRender();

      expect(await readKyronRenderStatus(14826, light(memory([504101], false, 3)))).toEqual({
        status: { status: "pending", inProgress: false, detail: '"Introduction" still showed the error from before this render.' },
        memory: { staleFailures: [504101], sawRendering: false, staleWaits: 4, checksSinceFull: 1, renderingIds: [] },
      });
      expect(mocks.reads).toEqual([
        "get_lesson_collection",
        "validate_lesson",
        "list_lesson_sections",
        "list_lesson_activities",
        "get_lesson_activity",
      ]);
      expect(mocks.activityReads).toEqual([504101]);
    });

    it("reads every activity in full on the first clear check and after three light ones", async () => {
      afterFirstRender();

      // A new render, or memory from before light checks existed.
      const first = await readKyronRenderStatus(14826, memory([504101]));

      expect(mocks.activityReads).toEqual(everyActivity);
      expect(first.memory).toMatchObject({ checksSinceFull: 0, renderingIds: [] });

      let current = first.memory;

      for (const since of [1, 2, 3]) {
        mocks.activityReads = [];
        current = (await readKyronRenderStatus(14826, current)).memory;

        expect(mocks.activityReads).toEqual([504101]);
        expect(current.checksSinceFull).toBe(since);
      }

      mocks.activityReads = [];

      expect((await readKyronRenderStatus(14826, current)).memory.checksSinceFull).toBe(0);
      expect(mocks.activityReads).toEqual(everyActivity);
    });

    it("keeps an old error whose list status was cleared while its video still shows it", async () => {
      afterFirstRender();
      mocks.render["504101"] = { status: "ok", videos: { lecture_video: "error" } };

      const first = await readKyronRenderStatus(14826, light(memory([504101])), { resultCounts: false });

      expect(mocks.activityReads).toEqual([504101]);
      expect(first).toMatchObject({ status: { status: "pending", inProgress: false }, memory: { staleFailures: [504101] } });
      // The next full check still waits on it instead of calling it this render's failure.
      expect((await readKyronRenderStatus(14826, { ...first.memory, checksSinceFull: 3 })).status).toMatchObject({
        status: "pending",
        inProgress: false,
      });

      // Listed as missing again, it is rendering: dropped, as in a full check.
      mocks.validation = [missing([504101, 504105])];

      expect((await readKyronRenderStatus(14826, light(memory([504101])))).memory.staleFailures).toEqual([]);
    });

    it("confirms a light 'done' by reading the activities it skipped", async () => {
      // A video part failed behind an "ok" list status.
      mocks.render = { "504105": { status: "ok", videos: { lecture_video: "error" } } };

      const failed = await readKyronRenderStatus(14826, light(memory()));

      expect(mocks.activityReads).toEqual(everyActivity);
      expect(failed.status).toEqual({
        status: "failed",
        message: 'Kyron could not render the video for "Linearity in PDEs".',
        activityIds: [504105],
      });
      expect(failed.memory.checksSinceFull).toBe(0);

      // A part still rendering behind an "ok" list status keeps it pending,
      // and the next light check watches that activity.
      mocks.render = { "504105": { status: "ok", videos: { lecture_video: "processing" } } };
      mocks.activityReads = [];

      const pending = await readKyronRenderStatus(14826, light(memory()));

      expect(pending).toEqual({
        status: { status: "pending", inProgress: true },
        memory: { staleFailures: [], sawRendering: true, staleWaits: 0, checksSinceFull: 0, renderingIds: [504105] },
      });

      mocks.activityReads = [];
      await readKyronRenderStatus(14826, pending.memory);

      expect(mocks.activityReads).toEqual([504105]);
    });

    it("confirms a light 'failed' the same way", async () => {
      mocks.render = {
        "504101": { status: "error", videos: { lecture_video: "error" } },
        "504106": { status: "ok", videos: { question_video: "error" } },
      };

      expect((await readKyronRenderStatus(14826, light(memory()))).status).toEqual({
        status: "failed",
        message: 'Kyron could not render the videos for "Introduction" and "Why is the equation u_t = a(x)u_{xx} + b(x)u still linear,…".',
        activityIds: [504101, 504106],
      });
      expect(mocks.activityReads).toEqual(everyActivity);
    });

    it("confirms the old-error timeout and counts that wait once", async () => {
      afterFirstRender();

      expect(await readKyronRenderStatus(14826, light(memory([504101], false, 39)))).toEqual({
        status: { status: "failed", message: 'Kyron still shows an error for "Introduction" after this render.', activityIds: [504101] },
        memory: { staleFailures: [504101], sawRendering: false, staleWaits: 40, checksSinceFull: 0, renderingIds: [] },
      });
      expect(mocks.activityReads).toEqual(everyActivity);

      // The confirmation finds another video rendering: keep waiting.
      mocks.render["504105"] = { status: "ok", videos: { lecture_video: "processing" } };

      expect(await readKyronRenderStatus(14826, light(memory([504101], false, 39)))).toEqual({
        status: { status: "pending", inProgress: true },
        memory: { staleFailures: [504101], sawRendering: true, staleWaits: 0, checksSinceFull: 0, renderingIds: [504105] },
      });
    });

    it("leaves a verdict that does not count yet unconfirmed, and skips Kyron's reason for it", async () => {
      expect(await readKyronRenderStatus(14826, light(memory()), { resultCounts: false })).toMatchObject({
        status: { status: "done" },
        memory: { checksSinceFull: 1 },
      });
      expect(mocks.activityReads).toEqual([]);

      mocks.render = { "504105": { status: "error", videos: { lecture_video: "error" } } };
      mocks.restStatus = { status: "error", status_message: "Could not start avatar video generation for scene 611410" };

      const source = await resolveContentSource("kyron_mcp", lesson);
      const pollState = { staleFailures: [], sawRendering: false, staleWaits: 0, checksSinceFull: 0, renderingIds: [] };

      expect(await source.getVideoStatus(lesson, "", pollState, { resultCounts: false })).toEqual({
        status: "failed",
        message: 'Kyron could not render the video for "Linearity in PDEs".',
        activityIds: ["504105"],
        pollState: { ...pollState, checksSinceFull: 1 },
      });
      expect(mocks.restReads).toBe(0);
    });

    it("keeps its memory through the Kyron source", async () => {
      afterFirstRender();

      const source = await resolveContentSource("kyron_mcp", lesson);
      const first = await source.getVideoStatus(lesson, "", { staleFailures: ["504101"] });

      expect(first.pollState).toEqual({ staleFailures: ["504101"], sawRendering: false, staleWaits: 1, checksSinceFull: 0, renderingIds: [] });

      mocks.activityReads = [];

      const second = await source.getVideoStatus(lesson, "", first.pollState);

      expect(mocks.activityReads).toEqual([504101]);
      expect(second.pollState).toMatchObject({ staleWaits: 2, checksSinceFull: 1 });
    });

    it("reads everything in full when the stored memory is from before light checks or damaged", async () => {
      afterFirstRender();

      const source = await resolveContentSource("kyron_mcp", lesson);
      const stored = [
        { staleFailures: ["504101"], sawRendering: false, staleWaits: 3 },
        { staleFailures: ["504101"], checksSinceFull: 1 },
        { staleFailures: ["504101"], checksSinceFull: 1, renderingIds: ["x", "0", "-1"] },
        { staleFailures: ["504101"], checksSinceFull: Number.NaN, renderingIds: [] },
        { staleFailures: ["504101"], checksSinceFull: -1, renderingIds: [] },
      ];

      for (const pollState of stored) {
        mocks.activityReads = [];
        await source.getVideoStatus(lesson, "", pollState);

        expect(mocks.activityReads).toEqual(everyActivity);
      }

      // Read directly, an invalid count gives a full check too.
      mocks.activityReads = [];
      await readKyronRenderStatus(14826, light(memory([504101]), Number.NaN));

      expect(mocks.activityReads).toEqual(everyActivity);
    });
  });
});

describe("applying a video format before QA and the review", () => {
  // A lesson whose template settings are all in place already.
  const TEMPLATE_READY = {
    slide_template: "custom_background",
    custom_video_background_image_url: "https://signed.example/background.png",
    should_scenes_show_bg_texture: false,
    should_scenes_show_logo: false,
    logo_image_overridden: true,
  };
  const setup = {
    primaryColor: "#A32638",
    textColor: "#363D45",
    background: async () => Buffer.from("background"),
    opening: async () => Buffer.from("opening"),
    closing: async () => Buffer.from("closing"),
    logo: async () => Buffer.from("logo"),
    openingNarration: "Welcome to Overfitting.",
    closingNarration: "Thank you for watching.",
  };
  // A template page as Kyron stores it, in the given setup.
  const page = (id: number, title: string, overrides: Record<string, unknown> = {}) => ({
    id,
    scene_order: 9,
    scene_title: title,
    scene_layout: "image_full",
    avatar_style: "invisible",
    scene_image_fit: "cover",
    scene_image_url: "https://signed.example/page.png",
    scene_narration: "Welcome.",
    ...overrides,
  });
  const byName = (name: string) => mocks.writes.filter((write) => write.name === name);
  const scenesOf = (write: { args: Record<string, unknown> }) =>
    (write.args.lecture_video as { scenes: Array<Record<string, unknown>> }).scenes;
  const uploads: string[] = [];

  beforeEach(() => {
    uploads.length = 0;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      uploads.push(`${String(init.method)} ${url}`);

      return new Response(null, { status: 200 });
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("puts the template page in the background of every scene and adds the two full-frame pages, rendering nothing", async () => {
    await expect(applyKyronVideoFormat(14826, setup)).resolves.toEqual({
      theme: "applied",
      settings: ["background", "texture", "logo"],
      scenesMoved: 0,
      opening: { status: "added", activityName: "Introduction", fallback: false },
      // No conclusion in this lesson: the closing page follows the last lecture.
      closing: { status: "added", activityName: "Linearity in PDEs", fallback: true },
    });

    expect(byName("create_direct_upload").map((write) => write.args.filename)).toEqual([
      "video-background.png",
      "video-logo.png",
      "opening-page.png",
      "closing-page.png",
    ]);
    expect(uploads).toHaveLength(4);
    // The page is the lesson's video background; the template's logo is the
    // lesson's own logo (Kyron's logo setting off: the page carries the logo);
    // Kyron's doodle texture is off.
    expect(byName("update_lesson")).toHaveLength(1);
    expect(byName("update_lesson")[0].args).toEqual({
      id: 23930,
      slide_template: "custom_background",
      primary_color: "#A32638",
      slide_text_color: "#363D45",
      image_signed_id: "signed-1",
      should_scenes_show_bg_texture: false,
      logo_image_signed_id: "signed-2",
      should_scenes_show_logo: false,
      lesson_lock_version: 7,
    });

    const [opening, closing] = byName("update_lesson_activity");

    // The Introduction's scenes move down one place; the opening page goes
    // first, in the Full Image layout the template's theme can draw.
    expect(opening.args.id).toBe(504101);
    expect(scenesOf(opening)).toEqual([
      { id: 610127, scene_order: 1 },
      { id: 610128, scene_order: 2 },
      {
        scene_order: 0,
        scene_title: FORMAT_OPENING_TITLE,
        scene_layout: "image_full",
        avatar_style: "invisible",
        scene_image_fit: "cover",
        scene_image_signed_id: "signed-3",
        scene_narration: "Welcome to Overfitting.",
      },
    ]);
    expect(closing.args.id).toBe(504105);
    expect(scenesOf(closing)).toEqual([
      expect.objectContaining({
        scene_order: 4,
        scene_title: FORMAT_CLOSING_TITLE,
        scene_layout: "image_full",
        scene_image_signed_id: "signed-4",
      }),
    ]);
    expect(JSON.stringify(mocks.writes)).not.toMatch(/"generate_|full_bleed_image/);
  });

  it("does nothing when the theme and both pages are already in place", async () => {
    mocks.lessonPatch = TEMPLATE_READY;
    mocks.extraScenes = {
      "504101": [page(1, FORMAT_OPENING_TITLE)],
      "504105": [page(2, FORMAT_CLOSING_TITLE)],
    };

    await expect(applyKyronVideoFormat(14826, setup)).resolves.toEqual({
      theme: "ok",
      settings: [],
      scenesMoved: 0,
      opening: { status: "ok", activityName: "Introduction", fallback: false },
      closing: { status: "ok", activityName: "Linearity in PDEs", fallback: true },
    });
    expect(mocks.writes).toEqual([]);
  });

  it("repairs pages written in a layout the theme cannot draw, changing only their setup", async () => {
    mocks.lessonPatch = TEMPLATE_READY;
    mocks.extraScenes = {
      "504101": [page(1, FORMAT_OPENING_TITLE, { scene_layout: "full_bleed_image" })],
      "504105": [page(2, FORMAT_CLOSING_TITLE, { scene_layout: "full_bleed_image", avatar_style: "circular" })],
    };

    await expect(applyKyronVideoFormat(14826, setup)).resolves.toMatchObject({
      theme: "ok",
      opening: { status: "repaired" },
      closing: { status: "repaired" },
    });
    expect(byName("create_direct_upload")).toEqual([]);
    expect(byName("update_lesson")).toEqual([]);
    expect(byName("update_lesson_activity").map((write) => [write.args.id, write.args.lesson_lock_version, scenesOf(write)])).toEqual([
      [504101, 7, [{ id: 1, scene_layout: "image_full", avatar_style: "invisible", scene_image_fit: "cover" }]],
      [504105, 7, [{ id: 2, scene_layout: "image_full", avatar_style: "invisible", scene_image_fit: "cover" }]],
    ]);
  });

  it("gives a page without its picture the picture again", async () => {
    mocks.lessonPatch = TEMPLATE_READY;
    mocks.extraScenes = {
      "504101": [page(1, FORMAT_OPENING_TITLE)],
      "504105": [page(2, FORMAT_CLOSING_TITLE, { scene_image_url: null })],
    };

    await expect(applyKyronVideoFormat(14826, setup)).resolves.toMatchObject({
      opening: { status: "ok" },
      closing: { status: "repaired" },
    });
    expect(byName("create_direct_upload").map((write) => write.args.filename)).toEqual(["closing-page.png"]);
    expect(scenesOf(byName("update_lesson_activity")[0])).toEqual([
      { id: 2, scene_layout: "image_full", avatar_style: "invisible", scene_image_fit: "cover", scene_image_signed_id: "signed-1" },
    ]);
  });

  it("puts the opening page in the first lecture of a course with no Introduction", async () => {
    // Like draft 14949: lectures and conversations only.
    mocks.activityTypes = { "504101": "lecture" };
    mocks.lessonPatch = TEMPLATE_READY;

    await expect(applyKyronVideoFormat(14826, setup)).resolves.toEqual({
      theme: "ok",
      settings: [],
      scenesMoved: 0,
      opening: { status: "added", activityName: "Introduction", fallback: true },
      closing: { status: "added", activityName: "Linearity in PDEs", fallback: true },
    });
    expect(byName("update_lesson_activity").map((write) => write.args.id)).toEqual([504101, 504105]);
  });

  it("never adds a page twice when it is already in another activity", async () => {
    mocks.lessonPatch = TEMPLATE_READY;
    // The opening page sits in the lecture, not the Introduction it would go in now.
    mocks.extraScenes = { "504105": [page(1, FORMAT_OPENING_TITLE), page(2, FORMAT_CLOSING_TITLE)] };

    await expect(applyKyronVideoFormat(14826, setup)).resolves.toMatchObject({
      opening: { status: "ok", activityName: "Linearity in PDEs", fallback: true },
      closing: { status: "ok" },
    });
    expect(mocks.writes).toEqual([]);
  });

  it("puts both pages in a course's only lecture video", async () => {
    mocks.activityTypes = { "504105": "reflection_conversation" };
    mocks.lessonPatch = TEMPLATE_READY;

    await expect(applyKyronVideoFormat(14826, setup)).resolves.toMatchObject({
      opening: { status: "added", activityName: "Introduction" },
      closing: { status: "added", activityName: "Introduction", fallback: true },
    });

    const [opening, closing] = byName("update_lesson_activity");

    expect([opening.args.id, closing.args.id]).toEqual([504101, 504101]);
    expect(scenesOf(opening).at(-1)).toMatchObject({ scene_title: FORMAT_OPENING_TITLE, scene_order: 0 });
    expect(scenesOf(closing)).toEqual([expect.objectContaining({ scene_title: FORMAT_CLOSING_TITLE })]);
  });

  it("says when a course has no lecture video to hold the pages", async () => {
    mocks.activityTypes = { "504101": "reflection_conversation", "504105": "clarifying_conversation" };
    mocks.lessonPatch = TEMPLATE_READY;

    await expect(applyKyronVideoFormat(14826, setup)).resolves.toEqual({
      theme: "ok",
      settings: [],
      scenesMoved: 0,
      opening: { status: "no_place", activityName: null, fallback: false },
      closing: { status: "no_place", activityName: null, fallback: false },
    });
    expect(mocks.writes).toEqual([]);
  });

  it("after a render, repairs and adds pages but never changes the theme", async () => {
    mocks.lessonPatch = TEMPLATE_READY;
    mocks.extraScenes = { "504105": [page(2, FORMAT_CLOSING_TITLE, { scene_layout: "full_bleed_image" })] };

    await expect(applyKyronVideoFormat(14826, setup, { mayChangeTheme: false })).resolves.toMatchObject({
      theme: "ok",
      opening: { status: "added" },
      closing: { status: "repaired" },
    });
    expect(byName("update_lesson")).toEqual([]);

    // Without the template's theme, nothing is touched at all.
    mocks.writes.length = 0;
    mocks.lessonPatch = {};
    await expect(applyKyronVideoFormat(14826, setup, { mayChangeTheme: false })).resolves.toEqual({
      theme: "not_applied",
      settings: [],
      scenesMoved: 0,
      opening: { status: "missing", activityName: null, fallback: false },
      closing: { status: "missing", activityName: null, fallback: false },
    });
    expect(mocks.writes).toEqual([]);
  });

  it("at render time only repairs: a missing page is reported, not added", async () => {
    mocks.lessonPatch = TEMPLATE_READY;
    mocks.extraScenes = { "504105": [page(2, FORMAT_CLOSING_TITLE, { scene_layout: "full_bleed_image" })] };

    await expect(applyKyronVideoFormat(14826, setup, { mayChangeTheme: false, mayAddPages: false })).resolves.toMatchObject({
      opening: { status: "missing", activityName: "Introduction" },
      closing: { status: "repaired" },
    });
    expect(byName("create_direct_upload")).toEqual([]);
    expect(byName("update_lesson_activity").map((write) => write.args.id)).toEqual([504105]);
  });

  it("repairs the settings of a course themed before: doodle texture off, the template's logo in place of the organization's", async () => {
    // Like draft 14951 on Dec 7, 2026: the theme and its background are in
    // place, Kyron's doodle texture is on and the organization's logo is used.
    mocks.lessonPatch = { ...TEMPLATE_READY, should_scenes_show_bg_texture: true, logo_image_overridden: false };
    mocks.extraScenes = { "504101": [page(1, FORMAT_OPENING_TITLE)], "504105": [page(2, FORMAT_CLOSING_TITLE)] };

    await expect(applyKyronVideoFormat(14826, setup)).resolves.toEqual({
      theme: "ok",
      settings: ["texture", "logo"],
      scenesMoved: 0,
      opening: { status: "ok", activityName: "Introduction", fallback: false },
      closing: { status: "ok", activityName: "Linearity in PDEs", fallback: true },
    });
    // The background stays: only the logo is sent.
    expect(byName("create_direct_upload").map((write) => write.args.filename)).toEqual(["video-logo.png"]);
    expect(byName("update_lesson").map((write) => write.args)).toEqual([
      {
        id: 23930,
        should_scenes_show_bg_texture: false,
        should_scenes_show_logo: false,
        logo_image_signed_id: "signed-1",
        lesson_lock_version: 7,
      },
    ]);
    expect(byName("update_lesson_activity")).toEqual([]);
  });

  it("sends only the setting still missing, and nothing after a render", async () => {
    mocks.lessonPatch = { ...TEMPLATE_READY, should_scenes_show_bg_texture: true };
    mocks.extraScenes = { "504101": [page(1, FORMAT_OPENING_TITLE)], "504105": [page(2, FORMAT_CLOSING_TITLE)] };

    await expect(applyKyronVideoFormat(14826, setup)).resolves.toMatchObject({ theme: "ok", settings: ["texture"] });
    expect(byName("create_direct_upload")).toEqual([]);
    expect(byName("update_lesson").map((write) => write.args)).toEqual([
      { id: 23930, should_scenes_show_bg_texture: false, lesson_lock_version: 7 },
    ]);

    // Once videos were rendered, a new background would re-render them all.
    mocks.writes.length = 0;
    await expect(applyKyronVideoFormat(14826, setup, { mayChangeTheme: false })).resolves.toMatchObject({
      theme: "ok",
      settings: [],
    });
    expect(byName("update_lesson")).toEqual([]);
  });

  it("moves content scenes off Full Image, where their picture hid the template, and leaves the template's pages", async () => {
    mocks.lessonPatch = TEMPLATE_READY;
    mocks.extraScenes = {
      "504101": [page(1, FORMAT_OPENING_TITLE)],
      "504105": [
        page(2, FORMAT_CLOSING_TITLE),
        page(5, "Equilibrium Reference", { avatar_style: "circular" }),
        page(6, "Restoring Force", { avatar_style: "invisible" }),
      ],
    };

    await expect(applyKyronVideoFormat(14826, setup)).resolves.toMatchObject({ settings: [], scenesMoved: 2 });
    expect(byName("update_lesson_activity").map((write) => [write.args.id, write.args.lesson_lock_version, scenesOf(write)])).toEqual([
      [
        504105,
        7,
        [
          { id: 5, scene_layout: "image_left", scene_image_fit: "contain" },
          // A hidden presenter comes back beside the picture.
          { id: 6, scene_layout: "image_left", scene_image_fit: "contain", avatar_style: "circular" },
        ],
      ],
    ]);

    // Not after a render, and not at render time.
    for (const options of [{ mayChangeTheme: false }, { mayChangeTheme: false, mayAddPages: false }]) {
      mocks.writes.length = 0;
      await expect(applyKyronVideoFormat(14826, setup, options)).resolves.toMatchObject({ scenesMoved: 0 });
      expect(byName("update_lesson_activity")).toEqual([]);
    }
  });

  it("asks Kyron to redraw one scene's picture, and nothing else, only while the scene is there", async () => {
    await expect(requestScenePictureRedraw(504105, "lecture_video", 610136)).resolves.toBe(true);
    expect(mocks.writes).toEqual([
      {
        name: "update_lesson_activity",
        args: { id: 504105, lesson_lock_version: 7, lecture_video: { scenes: [{ id: 610136, generate_scene_image: true }] } },
      },
    ]);

    // A lock conflict (another write in between) is read again and sent once more.
    mocks.writes.length = 0;
    mocks.writeErrorOnce = new KyronMcpError("KYRON_INVALID_RESPONSE", "Kyron update_lesson_activity failed: lock version is stale");
    await expect(requestScenePictureRedraw(504105, "lecture_video", 610136)).resolves.toBe(true);
    expect(mocks.writes).toHaveLength(1);

    // Any other refusal is passed on.
    mocks.writeErrorOnce = new KyronMcpError("KYRON_INVALID_RESPONSE", "Kyron update_lesson_activity failed: not enough credits");
    await expect(requestScenePictureRedraw(504105, "lecture_video", 610136)).rejects.toThrow("not enough credits");

    mocks.writes.length = 0;
    await expect(requestScenePictureRedraw(504105, "lecture_video", 999)).resolves.toBe(false);
    await expect(requestScenePictureRedraw(504105, "lecture", 610136)).resolves.toBe(false);
    expect(mocks.writes).toEqual([]);
  });

  it("lets a write Kyron refuses fail the step, so nothing is added twice", async () => {
    mocks.lessonPatch = TEMPLATE_READY;
    mocks.extraScenes = { "504101": [page(1, FORMAT_OPENING_TITLE, { scene_layout: "full_bleed_image" })] };
    mocks.writeError = new KyronMcpError("KYRON_INVALID_RESPONSE", "Kyron update_lesson_activity failed: lock version is stale");

    await expect(applyKyronVideoFormat(14826, setup)).rejects.toThrow(/stale/);
  });

  it("keeps the format's pages out of what QA checks", async () => {
    mocks.extraScenes = { "504101": [{ id: 3, scene_order: 9, scene_title: FORMAT_OPENING_TITLE, scene_narration: "Welcome." }] };

    const data = await readKyronLessonData(14826);
    const intro = mapKyronLesson(data).activities.find((activity) => activity.id === "504101");

    expect(intro?.scenes?.some((scene) => scene.title === FORMAT_OPENING_TITLE)).toBe(false);
  });
});

describe("checking a Kyron build that runs long or failed", () => {
  it("lists only the activities in error, read in full for the parts that failed", async () => {
    mocks.render = { "504101": { status: "error", videos: { lecture_video: "error" } } };

    const check = await readKyronBuildProblems(14826);

    expect(check).toMatchObject({
      collectionStatus: "done",
      lessonId: 23930,
      failed: [{ activityId: 504101, name: "Introduction", parts: ["lecture_video"], failedScenes: 0 }],
    });
    expect(check.activityCount).toBeGreaterThan(1);
    expect(typeof check.failed[0].sectionId).toBe("number");
    expect(mocks.activityReads).toEqual([504101]);
    expect(mocks.writes).toEqual([]);
  });

  it("finds nothing when every activity is fine", async () => {
    await expect(readKyronBuildProblems(14826)).resolves.toMatchObject({ failed: [] });
    expect(mocks.activityReads).toEqual([]);
  });
});

describe("requesting a Kyron render", () => {
  it("says when the request never reached the render tool, so it can be retried", async () => {
    mocks.failRead = { name: "get_lesson_collection", error: new KyronMcpError("KYRON_MCP_UNAVAILABLE", "Kyron MCP timed out.", true) };

    await expect(requestKyronRender(14826)).rejects.toBeInstanceOf(RenderNotSentError);
    expect(mocks.writes).toEqual([]);
  });

  it("does not claim a failed render call was never sent", async () => {
    mocks.writeError = new KyronMcpError("KYRON_MCP_UNAVAILABLE", "Kyron MCP timed out.", true);

    const request = requestKyronRender(14826);

    await expect(request).rejects.toBeInstanceOf(KyronMcpError);
    await expect(request).rejects.not.toBeInstanceOf(RenderNotSentError);
  });
});

describe("when the harness may change Kyron content", () => {
  const lesson = (title: string) => ({ title, kyronLessonId: 14826 }) as QaLesson;
  const source = (title: string) => resolveContentSource("kyron_mcp", lesson(title));

  it("writes to every draft and allows rendering by default, and never without write permission", async () => {
    for (const title of ["[QA Test] PDEs", "PDEs for CPE"]) {
      expect(await source(title)).toMatchObject({ writable: true, supportsVideo: true });
    }

    // An empty value is the same as an unset one.
    process.env.QA_KYRON_WRITES = " ";
    process.env.QA_KYRON_VIDEO = "";
    expect(await source("PDEs for CPE")).toMatchObject({ writable: true, supportsVideo: true });

    mocks.access = "read_only";

    expect(await source("[QA Test] PDEs")).toMatchObject({ writable: false, supportsVideo: false });
  });

  it("allows rendering by default without starting a render", async () => {
    await source("PDEs for CPE");

    expect(mocks.writes).toEqual([]);
  });

  it("follows an explicit write switch, and renders nothing without writes", async () => {
    process.env.QA_KYRON_WRITES = "off";
    expect(await source("[QA Test] PDEs")).toMatchObject({ writable: false, supportsVideo: false });

    process.env.QA_KYRON_VIDEO = "all";
    expect((await source("[QA Test] PDEs")).supportsVideo).toBe(false);

    process.env.QA_KYRON_WRITES = "test-only";
    expect(await source("[QA Test] PDEs")).toMatchObject({ writable: true, supportsVideo: true });
    expect(await source("PDEs for CPE")).toMatchObject({ writable: false, supportsVideo: false });
  });

  it("follows an explicit video switch", async () => {
    process.env.QA_KYRON_VIDEO = "off";
    expect(await source("[QA Test] PDEs")).toMatchObject({ writable: true, supportsVideo: false });

    process.env.QA_KYRON_VIDEO = "test-only";
    expect((await source("[QA Test] PDEs")).supportsVideo).toBe(true);
    expect((await source("PDEs for CPE")).supportsVideo).toBe(false);
  });

  it("treats a value it does not know as off", async () => {
    process.env.QA_KYRON_VIDEO = "yes";
    expect(await source("PDEs for CPE")).toMatchObject({ writable: true, supportsVideo: false });

    process.env.QA_KYRON_WRITES = "true";
    expect(await source("PDEs for CPE")).toMatchObject({ writable: false, supportsVideo: false });
  });

  it("refuses to render through a source with rendering off, before calling Kyron", async () => {
    process.env.QA_KYRON_VIDEO = "off";

    await expect((await source("PDEs for CPE")).requestVideo(lesson("PDEs for CPE"))).rejects.toThrow(
      /rendering is turned off on this site \(QA_KYRON_VIDEO\)/,
    );
    expect(mocks.reads).toEqual([]);
    expect(mocks.writes).toEqual([]);
  });

  it("says whether a switch or the Kyron connection stops writes and rendering", async () => {
    const causes = async () => {
      const { videoBlockedBy, writeBlockedBy } = await source("PDEs for CPE");

      return { videoBlockedBy, writeBlockedBy };
    };

    expect(await causes()).toEqual({ writeBlockedBy: null, videoBlockedBy: null });

    // Both switches allow it, but the Kyron connection cannot write.
    mocks.access = "read_only";
    expect(await causes()).toEqual({ writeBlockedBy: "kyron_access", videoBlockedBy: "kyron_access" });

    // A switch is named first: reconnecting Kyron would not lift it.
    process.env.QA_KYRON_VIDEO = "off";
    expect(await causes()).toEqual({ writeBlockedBy: "kyron_access", videoBlockedBy: "QA_KYRON_VIDEO" });

    process.env.QA_KYRON_WRITES = "off";
    expect(await causes()).toEqual({ writeBlockedBy: "QA_KYRON_WRITES", videoBlockedBy: "QA_KYRON_VIDEO" });

    // With writes off, rendering is off because of the write switch.
    mocks.access = "write";
    process.env.QA_KYRON_VIDEO = "all";
    expect(await causes()).toEqual({ writeBlockedBy: "QA_KYRON_WRITES", videoBlockedBy: "QA_KYRON_WRITES" });

    process.env.QA_KYRON_WRITES = "all";
    process.env.QA_KYRON_VIDEO = "off";
    expect(await causes()).toEqual({ writeBlockedBy: null, videoBlockedBy: "QA_KYRON_VIDEO" });
  });

  it("tells a missing Kyron connection apart from one without write permission", async () => {
    const causes = async () => {
      const { videoBlockedBy, writeBlockedBy } = await source("PDEs for CPE");

      return { videoBlockedBy, writeBlockedBy };
    };

    mocks.access = "not_connected";
    expect(await causes()).toEqual({ writeBlockedBy: "kyron_not_connected", videoBlockedBy: "kyron_not_connected" });
    expect(await source("PDEs for CPE")).toMatchObject({ writable: false, supportsVideo: false });

    // A switch is still named first.
    process.env.QA_KYRON_VIDEO = "off";
    expect(await causes()).toEqual({ writeBlockedBy: "kyron_not_connected", videoBlockedBy: "QA_KYRON_VIDEO" });

    process.env.QA_KYRON_WRITES = "off";
    expect(await causes()).toEqual({ writeBlockedBy: "QA_KYRON_WRITES", videoBlockedBy: "QA_KYRON_VIDEO" });
  });

  it("refuses writes and renders without a Kyron connection, saying it is not connected", async () => {
    mocks.access = "not_connected";

    const kyron = await source("PDEs for CPE");

    await expect(kyron.writeField(lesson("PDEs for CPE"), "504101", "narration", "Hello")).rejects.toThrow(
      "Writing to this Kyron draft is not allowed: Kyron is not connected. The admin connects it on the Kyron page.",
    );
    await expect(kyron.requestVideo(lesson("PDEs for CPE"))).rejects.toThrow(
      "Video rendering is off: Kyron is not connected. The admin connects it on the Kyron page.",
    );
    await expect(kyron.requestVideo(lesson("PDEs for CPE"))).rejects.not.toThrow(/write permission/);
    expect(mocks.writes).toEqual([]);
  });

  it("refuses writes and renders without write permission, naming the Kyron connection", async () => {
    mocks.access = "read_only";

    const kyron = await source("PDEs for CPE");

    await expect(kyron.writeField(lesson("PDEs for CPE"), "504101", "narration", "Hello")).rejects.toThrow(
      "the Kyron connection has no write permission. The admin can reconnect Kyron on the Kyron page.",
    );
    await expect(kyron.requestVideo(lesson("PDEs for CPE"))).rejects.toThrow(/^Video rendering is off: the Kyron connection/);
    await expect(kyron.requestVideo(lesson("PDEs for CPE"))).rejects.not.toThrow(/QA_KYRON/);
    expect(mocks.writes).toEqual([]);
  });

  it("names the switch only when a switch stops rendering", () => {
    expect(videoOffReason("QA_KYRON_VIDEO")).toBe("Video rendering is turned off on this site (QA_KYRON_VIDEO).");
    expect(videoOffReason("QA_KYRON_WRITES")).toBe("Video rendering is turned off on this site (QA_KYRON_WRITES).");
    expect(videoOffReason("kyron_access")).toBe(
      "Video rendering is off: the Kyron connection has no write permission. The admin can reconnect Kyron on the Kyron page.",
    );
    expect(videoOffReason("kyron_not_connected")).toBe(
      "Video rendering is off: Kyron is not connected. The admin connects it on the Kyron page.",
    );
    expect(videoOffReason(null)).toBe("Video rendering is turned off.");
  });
});
