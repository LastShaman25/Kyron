import { describe, expect, it, vi } from "vitest";

import fixture from "./fixtures/kyron-lesson-23930.json";

vi.mock("server-only", () => ({}));
vi.mock("@/server/kyron-mcp/service", () => ({
  withKyronReader: vi.fn(),
  withKyronWriter: vi.fn(),
  hasKyronWriteAccess: async () => false,
}));
vi.mock("@/server/qa/repository", () => ({
  findLessonByKyronDraft: vi.fn(),
  getContentVersion: vi.fn(),
  getRun: vi.fn(),
  listContentVersions: vi.fn(),
}));

import { mapCourseReview } from "@/server/kyron-content/course-review";
import { mapDraftContent, type KyronDraftRecords } from "@/server/kyron-content/read-draft";
import { describeLocation, markAppliedProposals, revisionKind } from "@/server/kyron-content/revisions";
import { qaUseFor } from "@/server/kyron-mcp/qa-tools";
import { FORMAT_OPENING_TITLE } from "@/server/qa/kyron-lesson";
import { reviewFingerprint } from "@/server/qa/snapshot";
import { currentValues, latestRevisionByKey, liveStatus } from "@/features/kyron-content/revision-status";
import { diffWords } from "@/features/kyron-content/word-diff";
import { filterKyronTools, groupKyronTools } from "@/features/kyron-mcp/tool-groups";
import type { KyronMcpToolSummary, KyronRevisionVersion, QaVersionContent } from "@/types/api";

const activities = fixture.activities as Record<string, Record<string, unknown>>;

// The fixture plus the presentation settings and signed links a live read
// returns, so the test proves no link reaches the view.
function records(): KyronDraftRecords {
  const lecture = structuredClone(activities["504105"]) as Record<string, unknown> & {
    lecture_video: { scenes: Array<Record<string, unknown>> };
  };

  lecture.lecture_video.scenes[0].scene_video_url = "https://cdn.kyron.example/signed/video.mp4?sig=abc";

  return {
    collection: fixture.collection,
    lesson: {
      ...fixture.lesson,
      avatar_display_name: "Marcus D",
      avatar_visible: true,
      avatar_image_url: "https://cdn.kyron.example/avatar.png",
      logo_image_url: "https://cdn.kyron.example/logo.png?sig=1",
      tts_voice: { provider: "chirp3_hd", label: "Alex", sample_url: "https://cdn.kyron.example/voice.mp3" },
      tts_accent: { accent: "USA" },
      slide_template: "doodle",
      subtitle_languages: ["en"],
      grading_scheme: "completion",
      should_scenes_show_logo: true,
      custom_video_background_image_url: "https://cdn.kyron.example/bg.png",
      lesson_misconceptions: [
        { name: "Order Is Not Variable Count", description: "Confusing order and number of variables", target_activity_id: 504108 },
      ],
    },
    lockVersion: { lock_version: 3 },
    sections: fixture.sections,
    activities: [activities["504101"], lecture, activities["504106"]],
    vocabulary: fixture.vocabulary,
    validation: [{ name: "Some videos are missing", activity_ids: [504101, 504105] }],
  };
}

describe("Kyron draft content view", () => {
  const view = mapDraftContent(14826, records(), "2026-11-04T18:00:00.000Z");

  it("organizes the lesson, sections, activities, scenes and vocabulary", () => {
    expect(view).toMatchObject({ draftId: 14826, name: fixture.collection.name, status: "done", lockVersion: 3 });
    expect(view.sections[0]).toMatchObject({ id: 64011, topic: "PDE Order and Linearity" });
    expect(view.sections[0].essentialQuestions.length).toBeGreaterThan(0);
    expect(view.activities.map((activity) => [activity.id, activity.typeLabel])).toEqual([
      ["504101", "Introduction"],
      ["504105", "Lecture"],
      ["504106", "Clarifying conversation"],
    ]);
    expect(view.activities[1].scenes.map((scene) => scene.id)).toEqual(["610135", "610136", "610137", "610138"]);
    expect(view.activities[1].scenes[0]).toMatchObject({ partLabel: "Lecture video", hasVideo: true, hasCaptions: true });
    expect(view.activities[2].scenes.map((scene) => scene.partLabel)).toEqual(["Question video", "Wait video"]);
    expect(view.activities[2].modelAnswers.length).toBe(1);
    expect(view.activities[2].knowledge[0].misconceptions.length).toBeGreaterThan(0);
    expect(view.vocabulary[0].term.value).toBe("black–scholes equation");
    expect(view.misconceptions).toEqual([
      { name: "Order Is Not Variable Count", description: "Confusing order and number of variables", targetActivityId: 504108 },
    ]);
    expect(view.publishCheck).toEqual([{ name: "Some videos are missing", activityCount: 2 }]);
  });

  it("marks what the QA agent may do with each field, by the revision agent's rules", () => {
    const lecture = view.activities[1];
    const conversation = view.activities[2];
    const field = (fields: typeof lecture.fields, label: string) => fields.find((item) => item.label.startsWith(label));

    expect(lecture.scenes[0].fields.find((item) => item.label === "Narration")).toMatchObject({
      key: "504105::scenes.610135.narration",
      access: "qa_fixes",
    });
    expect(field(lecture.fields, "Script")).toMatchObject({ access: "qa_reads" });
    expect(field(conversation.fields, "Question")).toMatchObject({ key: "504106::question.prompt", access: "qa_fixes" });
    expect(field(conversation.fields, "Model answer")).toMatchObject({ access: "qa_fixes" });
    expect(view.lessonFields.find((item) => item.label === "Objective")).toMatchObject({
      key: "::lesson.objective",
      access: "qa_fixes",
    });
    expect(view.lessonFields.find((item) => item.label === "Intended time")).toMatchObject({ value: "15 min", access: "qa_reads" });
    expect(view.vocabulary[0].definition).toMatchObject({ key: "vocabulary::vocabulary.209582.definition", access: "qa_fixes" });
    expect(view.presentation.map((item) => item.label)).toEqual(
      expect.arrayContaining(["Avatar", "Voice", "Slide template", "Subtitle languages", "Grading"]),
    );
  });

  it("never passes a link to the browser", () => {
    expect(JSON.stringify(view)).not.toMatch(/https?:|link removed/);
  });
});

type ReviewRecords = Omit<KyronDraftRecords, "lesson" | "activities"> & {
  lesson: Record<string, unknown>;
  activities: Array<Record<string, unknown>>;
};

// The admin records plus what the review must also cover: the CPE/Stevens
// opening page (with a signed picture link), Kyron's editor state, a choice
// question and an asset with a script but no scenes.
function reviewRecords(): ReviewRecords {
  const base = records();
  const intro = structuredClone(activities["504101"]);

  scenesOf(intro).push({
    id: 700001,
    scene_order: -1,
    scene_title: FORMAT_OPENING_TITLE,
    scene_text: "",
    scene_narration: "<p>Welcome to the course.</p>",
    scene_layout: "full_bleed_image",
    scene_image_fit: "cover",
    avatar_style: "invisible",
    scene_image_url: "https://cdn.kyron.example/signed/opening.png?sig=1",
    scene_thumbnail_url: "https://cdn.kyron.example/signed/opening-thumb.png?sig=2",
  });

  return {
    ...base,
    lesson: { ...(base.lesson as Record<string, unknown>), creation_stage: "review", has_unpublished_changes: true },
    activities: [
      intro,
      ...(base.activities.slice(1) as Array<Record<string, unknown>>),
      {
        id: 504108,
        name: "Which is linear?",
        activity_type: "multiple_choice_learning",
        lesson_section_id: 64011,
        question: "Which PDE is linear?",
        answer: "Only u_t = u_xx is linear in u.",
        responses: [
          { internal_id: 1, answer: "u_t = u_xx", is_correct: true },
          { internal_id: 2, answer: "u_t = u u_x", is_correct: false },
        ],
      },
      { id: 504109, name: "Read the notes", activity_type: "lecture", lesson_section_id: 64011, content: "<p>Read the notes on order.</p>" },
    ],
  };
}

function scenesOf(activity: Record<string, unknown>, part = "lecture_video"): Array<Record<string, unknown>> {
  return (activity[part] as { scenes: Array<Record<string, unknown>> }).scenes;
}

describe("course review copy", () => {
  const review = mapCourseReview(reviewRecords());

  it("has every block of the course content", () => {
    expect(review.lessonFields.map((field) => field.label)).toEqual([
      "Name",
      "Description",
      "Audience",
      "Objective",
      "Intended time",
      "Lesson type",
    ]);
    expect(review.lessonFields.find((field) => field.label === "Intended time")?.value).toBe("15 min");
    expect(review.presentation.map((item) => item.label)).toEqual(
      expect.arrayContaining(["Avatar", "Voice", "Slide template", "Subtitle languages", "Grading"]),
    );
    expect(review.sections[0]).toMatchObject({ id: 64011, topic: "PDE Order and Linearity" });
    expect(review.sections[0].objectives).toHaveLength(1);
    expect(review.sections[0].understandings.length).toBeGreaterThan(0);
    expect(review.sections[0].essentialQuestions).toHaveLength(3);
    expect(review.misconceptions).toEqual([
      { name: "Order Is Not Variable Count", description: "Confusing order and number of variables", targetActivityId: 504108 },
    ]);
    expect(review.vocabulary[0]).toEqual({ id: "209582", term: "black–scholes equation", definition: expect.stringContaining("finance") });
    expect(review.activities.map((activity) => [activity.id, activity.typeLabel, activity.sectionId])).toEqual([
      ["504101", "Introduction", 64011],
      ["504105", "Lecture", 64011],
      ["504106", "Clarifying conversation", 64011],
      ["504108", "Multiple choice learning", 64011],
      ["504109", "Lecture", 64011],
    ]);
  });

  it("leaves out Kyron's own editor state", () => {
    expect(review.presentation.map((item) => item.label)).not.toContain("Editor stage");
    expect(review.presentation.map((item) => item.label)).not.toContain("Unpublished changes");
  });

  it("copies every asset's contents, with each scene's setup and the format's pages labelled", () => {
    const [intro, lecture, conversation, choice, reading] = review.activities;

    expect(intro.scenes[0]).toEqual({
      id: "700001",
      part: "lecture_video",
      partLabel: "Lecture video",
      title: FORMAT_OPENING_TITLE,
      onScreenText: null,
      narration: "Welcome to the course.",
      layout: "full_bleed_image",
      avatarStyle: "invisible",
      imageFit: "cover",
      formatPage: "opening",
      media: { hasPicture: true, generationFailed: false },
    });
    expect(intro.scenes.slice(1).map((scene) => scene.formatPage)).toEqual([null, null]);
    // With scenes, the narration is in the scenes, not a separate script.
    expect(lecture.script).toBeNull();
    expect(lecture.scenes).toHaveLength(4);
    expect(lecture.scenes[0]).toMatchObject({
      id: "610135",
      title: "Linearity vs Order",
      layout: "full_bleed_image",
      avatarStyle: "circular",
      imageFit: "cover",
      narration: expect.stringMatching(/^Now shift from order/),
    });
    expect(conversation).toMatchObject({ explanation: null, options: [], modelAnswer: expect.stringContaining("linear") });
    expect(conversation.question).toContain("still linear");
    expect(conversation.modelAnswers).toHaveLength(1);
    expect(conversation.questionBank.length).toBeGreaterThan(0);
    expect(conversation.knowledge[0].misconceptions.length).toBeGreaterThan(0);
    expect(conversation.scenes.map((scene) => scene.partLabel)).toEqual(["Question video", "Wait video"]);
    expect(choice).toMatchObject({
      question: "Which PDE is linear?",
      explanation: "Only u_t = u_xx is linear in u.",
      modelAnswer: null,
      options: [
        { id: "1", text: "u_t = u_xx", correct: true },
        { id: "2", text: "u_t = u u_x", correct: false },
      ],
    });
    expect(reading).toMatchObject({ script: "Read the notes on order.", scenes: [] });
  });

  it("never contains a link", () => {
    expect(JSON.stringify(review)).not.toMatch(/https?:|link removed/);
  });

  it("keeps its fingerprint when only Kyron's own state changes", () => {
    const changed = reviewRecords();
    const lecture = changed.activities[1];
    const [first, second] = scenesOf(lecture);

    changed.lesson = { ...changed.lesson, has_unpublished_changes: false, creation_stage: "published" };
    lecture.status = "error";
    lecture.lecture_video = { ...(lecture.lecture_video as Record<string, unknown>), video_status: "error" };
    first.scene_image_url = null;
    first.scene_video_url = "https://cdn.kyron.example/signed/other.mp4?sig=3";
    first.scene_thumbnail_url = "https://cdn.kyron.example/signed/thumb.png?sig=4";
    first.scene_captions_vtt_url = null;
    second.scene_generation_status = "error";

    const after = mapCourseReview(changed);

    expect(after.activities[1].scenes[0].media.hasPicture).toBe(false);
    expect(after.activities[1].scenes[1].media.generationFailed).toBe(true);
    expect(reviewFingerprint(after)).toBe(reviewFingerprint(review));
  });

  it("changes its fingerprint when the content, a scene's setup or a setting changes", () => {
    const narration = reviewRecords();
    const layout = reviewRecords();
    const setting = reviewRecords();
    const answer = reviewRecords();

    scenesOf(narration.activities[1])[0].scene_narration = "<p>Something else.</p>";
    scenesOf(layout.activities[1])[0].scene_layout = "image_info";
    setting.lesson = { ...setting.lesson, slide_template: "custom_background" };
    answer.activities[3].responses = [
      { internal_id: 1, answer: "u_t = u_xx", is_correct: false },
      { internal_id: 2, answer: "u_t = u u_x", is_correct: true },
    ];

    for (const changed of [narration, layout, setting, answer]) {
      expect(reviewFingerprint(mapCourseReview(changed))).not.toBe(reviewFingerprint(review));
    }
  });

  it("gives the same fingerprint whatever order the stored keys come back in", () => {
    const reversed = JSON.parse(JSON.stringify(review), (_key, value: unknown) =>
      typeof value === "object" && value !== null && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).reverse())
        : value,
    );

    expect(reviewFingerprint(reversed)).toBe(reviewFingerprint(review));
  });
});

describe("QA revision history", () => {
  const content: QaVersionContent = {
    lesson: { title: "PDEs", description: null, audience: null, learningObjectives: [], durationSeconds: null, assetType: null },
    activities: [
      {
        id: "504103",
        title: "Read PDE Notation",
        type: "instruction",
        narration: null,
        onScreenText: null,
        question: null,
        tutorGuidance: null,
        media: [],
        scenes: [
          { id: "610129", part: "lecture_video", title: "Notation", onScreenText: null, narration: "a", hasVideo: false },
          { id: "610130", part: "lecture_video", title: "Order of a PDE", onScreenText: null, narration: "b", hasVideo: false },
        ],
      },
      {
        id: "vocabulary",
        title: "Vocabulary",
        type: "other",
        narration: null,
        onScreenText: null,
        question: null,
        tutorGuidance: null,
        media: [],
        terms: [{ id: "209582", term: "black–scholes equation", definition: "x" }],
      },
    ],
  };

  it("places each change in plain words", () => {
    expect(describeLocation(content, "504103", "scenes.610130.narration")).toBe(
      "Read PDE Notation › Scene 2 “Order of a PDE” › Narration",
    );
    expect(describeLocation(content, "vocabulary", "vocabulary.209582.definition")).toBe(
      "Vocabulary › “black–scholes equation” › Definition",
    );
    expect(describeLocation(content, null, "lesson.objective")).toBe("Lesson › Objective");
    expect(describeLocation(null, "504106", "question.prompt")).toBe("Activity 504106 › Question");
  });

  it("sorts versions by who changed the content", () => {
    const change = [{ activityId: "1", fieldPath: "narration", before: "a", after: "b", rationale: "", findingIds: [], criterionIds: [] }];

    expect(revisionKind({ status: "applied", author: "QA revision agent", changes: change })).toBe("qa_applied");
    expect(revisionKind({ status: "applied", author: "QA revision agent, approved by a person", changes: change })).toBe("qa_approved");
    expect(revisionKind({ status: "proposed", author: "QA revision agent", changes: change })).toBe("qa_proposed");
    expect(revisionKind({ status: "applied", author: "Kyron generation", changes: change })).toBe("kyron_read");
    expect(revisionKind({ status: "applied", author: "Changed in Kyron outside the QA agent", changes: change })).toBe("outside_change");
  });

  it("marks a proposal a later QA version applied, and compares fixes with Kyron now", () => {
    const key = "504103::scenes.610130.narration";
    const versions = markAppliedProposals([
      version(6, "qa_approved", key, "fixed"),
      version(5, "qa_proposed", key, "fixed"),
    ]);

    expect(versions[1].changes[0].appliedInVersion).toBe(6);
    expect(latestRevisionByKey(versions).get(key)).toBe(6);

    const now = new Map([[key, "fixed "]]);

    expect(liveStatus("qa_approved", versions[0].changes[0], now)).toBe("in_kyron");
    expect(liveStatus("qa_approved", versions[0].changes[0], new Map([[key, "edited"]]))).toBe("changed_since");
    expect(liveStatus("qa_proposed", versions[1].changes[0], now)).toBe("applied_later");
    expect(liveStatus("qa_applied", versions[0].changes[0], null)).toBe("not_checked");
  });

  it("reads the current value of every revisable field from the content view", () => {
    const values = currentValues(mapDraftContent(14826, records(), "2026-11-04T18:00:00.000Z"));

    expect(values?.get("504105::scenes.610135.title")).toBe("Linearity vs Order");
    expect(values?.get("vocabulary::vocabulary.209582.term")).toBe("black–scholes equation");
  });
});

describe("word diff", () => {
  it("marks only the words that changed", () => {
    expect(diffWords("The order is the number of variables.", "The order is the highest derivative.")).toEqual([
      { text: "The order is the ", kind: "same" },
      { text: "number of variables.", kind: "removed" },
      { text: "highest derivative.", kind: "added" },
    ]);
    expect(diffWords("", "New text")).toEqual([{ text: "New text", kind: "added" }]);
  });
});

describe("Kyron tool catalog", () => {
  const tool = (name: string, readOnly: boolean): KyronMcpToolSummary => ({
    name,
    title: null,
    description: `${name} description`,
    inputSchema: {},
    outputSchema: null,
    annotations: { readOnlyHint: readOnly },
    explorerAllowed: readOnly,
    qaUse: qaUseFor(name),
  });
  const tools = [
    tool("get_lesson_activity", true),
    tool("update_lesson_activity", false),
    tool("get_lesson_segment_transcript", true),
    tool("publish_lesson_collection", false),
    tool("list_comment_threads", true),
    tool("list_organization_avatars", true),
    tool("get_lesson_instance_transcript", true),
    tool("regenerate_all_lesson_videos", false),
    tool("transcribe_audio", false),
  ];

  it("groups tools by area and labels how QA uses them", () => {
    expect(groupKyronTools(tools).map((group) => [group.label, group.tools.map((item) => item.name)])).toEqual([
      ["Learner activity", ["get_lesson_instance_transcript"]],
      ["Review comments", ["list_comment_threads"]],
      ["Courses and drafts", ["publish_lesson_collection"]],
      ["Look and feel", ["list_organization_avatars"]],
      ["Lesson content", ["get_lesson_activity", "update_lesson_activity", "get_lesson_segment_transcript", "regenerate_all_lesson_videos"]],
      ["Other", ["transcribe_audio"]],
    ]);
    expect(tools.map((item) => item.qaUse)).toEqual(["reads", "writes", "forbidden", null, null, null, null, "renders", null]);
  });

  it("filters by search text and QA use", () => {
    expect(filterKyronTools(tools, { query: "COMMENT", usedByQa: false }).map((item) => item.name)).toEqual(["list_comment_threads"]);
    expect(filterKyronTools(tools, { query: "", usedByQa: true })).toHaveLength(4);
  });
});

function version(versionNumber: number, kind: KyronRevisionVersion["kind"], key: string, after: string): KyronRevisionVersion {
  return {
    id: `v${versionNumber}`,
    versionNumber,
    kind,
    author: "QA revision agent",
    model: null,
    summary: "",
    runId: null,
    createdAt: "2026-11-02T18:00:00.000Z",
    changes: [{ key, location: "", before: "wrong", after, rationale: "", findings: [], appliedInVersion: null }],
  };
}
