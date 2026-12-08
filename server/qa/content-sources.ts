import "server-only";

import {
  getDraftWorkspaceById,
  updateDraftWorkspace,
} from "@/server/drafts/workspaces/repository";
import { getKyronLessonCollection } from "@/server/kyron/client";
import { mapCourseReview } from "@/server/kyron-content/course-review";
import { readScenePicture } from "@/server/kyron-content/scene-picture";
import { type KyronAccess, kyronAccess } from "@/server/kyron-mcp/service";
import { repairFormatPagesForRender } from "@/server/video-formats/setup";
import type { DraftWorkspace, QaContentSourceKind, QaKyronBlock, QaLesson } from "@/types/api";

import {
  buildSetupPacket,
  isSetupFieldPath,
  readWorkspaceSetupField,
  setupFieldUpdate,
} from "./course-setup-fields";
import {
  mapKyronLesson,
  parseKyronLessonData,
  readKyronCaptions,
  readKyronField,
  readKyronFailedVideos,
  readKyronLessonRecords,
  readKyronRenderStatus,
  requestKyronRender,
  requestScenePictureRedraw,
  writeKyronField,
  type KyronRenderMemory,
} from "./kyron-lesson";
import { renderBlockers } from "./scene-layouts";
import type { LessonPacket, VideoPollState } from "./types";
import { loadWorkspaceReferences } from "./workspace-references";

// A failed render says which videos failed and, when Kyron gives one, why
// (activityIds: the activities whose video failed, when known). A pending one
// may say what it waits on, and whether anything shows the render running
// (inProgress: false when it only waits on old errors).
export type VideoJobStatus = (
  | { status: "pending"; detail?: string; inProgress?: boolean }
  | { status: "done" }
  | { status: "failed"; message: string; activityIds?: string[] }
) & { pollState?: VideoPollState };

export type { VideoPollState };

// resultCounts is false while the pipeline will ignore a "done" or "failed"
// anyway (the render was not yet seen in progress): a source may then skip
// the extra reads that confirm one.
export type VideoStatusOptions = { resultCounts?: boolean };

// Drafts whose name starts with this may be changed while writes are limited
// to test content.
export const TEST_CONTENT_PREFIX = "[QA Test]";

// Where QA content comes from and whether the agent can change it. Every
// source feeds the same normalized snapshot.
export type LessonContentSource = {
  kind: QaContentSourceKind;
  readable: boolean;
  writable: boolean;
  supportsVideo: boolean;
  // Why a Kyron course may not be written or rendered (null when it may, and
  // on sources that never are), so messages send the admin to the right fix.
  writeBlockedBy: QaKyronBlock | null;
  videoBlockedBy: QaKyronBlock | null;
  // forReview: read because a person opened the course to check it, not for
  // QA's own work (only the log label differs).
  readLesson(lesson: QaLesson, options?: { forReview?: boolean }): Promise<LessonPacket>;
  readField(lesson: QaLesson, activityId: string, fieldPath: string): Promise<string | null>;
  writeField(lesson: QaLesson, activityId: string, fieldPath: string, value: string): Promise<void>;
  requestVideo(lesson: QaLesson): Promise<string>;
  // Kyron, just before a render is requested: first repairs the template's
  // pages (what it did goes on the run at once, since Kyron changed), then
  // lists what would make Kyron fail to render (a scene in a layout the
  // lesson's theme cannot draw). Each throws when Kyron could not be read or
  // written, so the step tries again.
  repairBeforeRender?(lesson: QaLesson): Promise<Array<{ level: "info" | "warn"; message: string }>>;
  renderBlockers?(lesson: QaLesson): Promise<string[]>;
  // Read just before a render is requested: the state its first check starts from.
  readVideoBaseline?(lesson: QaLesson): Promise<VideoPollState>;
  getVideoStatus(
    lesson: QaLesson,
    jobId: string,
    pollState?: VideoPollState | null,
    options?: VideoStatusOptions,
  ): Promise<VideoJobStatus>;
  downloadVideo(lesson: QaLesson, jobId: string): Promise<{ fileName: string; bytes: Uint8Array }>;
  // Sources that render their own video can return its spoken text directly
  // (for Kyron, the captions) instead of a file to transcribe.
  readRenderedNarration?(lesson: QaLesson): Promise<string>;
  // Kyron: one scene's picture for QA's picture check (null when the scene
  // has none), and a redraw of it (false when the scene is gone). A redraw
  // is refused when the source may not be written.
  readScenePicture?(activityId: string, sceneId: string): Promise<{ bytes: Uint8Array; contentType: string } | null>;
  redrawScenePicture?(activityId: string, part: string, sceneId: string): Promise<boolean>;
};

export class ContentSourceUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContentSourceUnavailableError";
  }
}

// Whether a source may write or render depends on the switches, the lesson
// (when a switch is "test-only") and the Kyron sign-in, so it is resolved per run.
export async function resolveContentSource(
  kind: QaContentSourceKind,
  lesson: QaLesson,
): Promise<LessonContentSource> {
  switch (kind) {
    case "manual":
      return manualSource;
    case "workspace_setup":
      return workspaceSetupSource;
    case "kyron_mcp": {
      // A switch is named before the Kyron connection: it is the admin's own
      // choice, and reconnecting Kyron would not lift it.
      const writeBlockedBy: QaKyronBlock | null = !allowedFor(lesson, "QA_KYRON_WRITES")
        ? "QA_KYRON_WRITES"
        : connectionBlock(await kyronAccess());

      // Rendering needs writes too. Even when allowed, nothing renders until a
      // person approves the course's content and scenes.
      return kyronSource({
        writeBlockedBy,
        videoBlockedBy: allowedFor(lesson, "QA_KYRON_VIDEO") ? writeBlockedBy : "QA_KYRON_VIDEO",
      });
    }
  }
}

function connectionBlock(access: KyronAccess): QaKyronBlock | null {
  switch (access) {
    case "write":
      return null;
    case "read_only":
      return "kyron_access";
    case "not_connected":
      return "kyron_not_connected";
  }
}

// Why a Kyron course is not rendered, in a sentence that sends the admin to
// the right fix: a site switch, or connecting Kyron.
export function videoOffReason(cause: QaKyronBlock | null): string {
  const connection = kyronConnectionProblem(cause);

  return connection
    ? `Video rendering is off: ${connection}`
    : `Video rendering is turned off${cause ? ` on this site (${cause})` : ""}.`;
}

// The Kyron connection's part in a block, and what the admin does about it;
// null when a site switch (or nothing) is the cause.
function kyronConnectionProblem(cause: QaKyronBlock | null): string | null {
  switch (cause) {
    case "kyron_not_connected":
      return "Kyron is not connected. The admin connects it on the Kyron page.";
    case "kyron_access":
      return "the Kyron connection has no write permission. The admin can reconnect Kyron on the Kyron page.";
    default:
      return null;
  }
}

// The course setup lives in the launcher's own workspace, so the agent can
// read it with its source material and apply fixes before Kyron generation.
const workspaceSetupSource: LessonContentSource = {
  kind: "workspace_setup",
  readable: true,
  writable: true,
  supportsVideo: false,
  writeBlockedBy: null,
  videoBlockedBy: null,
  async readLesson(lesson) {
    const workspace = await requireWorkspace(lesson);

    return buildSetupPacket(workspace, await workspaceReferences(lesson, workspace));
  },
  async readField(lesson, _activityId, fieldPath) {
    if (!isSetupFieldPath(fieldPath)) {
      return null;
    }

    return readWorkspaceSetupField(await requireWorkspace(lesson), fieldPath);
  },
  async writeField(lesson, _activityId, fieldPath, value) {
    const update = isSetupFieldPath(fieldPath) ? setupFieldUpdate(fieldPath, value) : null;

    if (!update) {
      throw new Error(`"${value}" is not a valid value for ${fieldPath}.`);
    }

    const saved = await updateDraftWorkspace(lesson.workspaceId ?? "", lesson.ownerId, update);

    if (!saved) {
      throw new ContentSourceUnavailableError(
        "The workspace can no longer be edited: it was submitted or a course setup is being generated.",
      );
    }
  },
  requestVideo: unsupported("A course setup has no video."),
  getVideoStatus: unsupported("A course setup has no video."),
  downloadVideo: unsupported("A course setup has no video."),
};

// Generated lesson content pasted on the workspace page. The agent cannot
// change it; fixes are proposed for a person to apply in Kyron Studio.
const manualSource: LessonContentSource = {
  kind: "manual",
  readable: false,
  writable: false,
  supportsVideo: false,
  writeBlockedBy: null,
  videoBlockedBy: null,
  readLesson: unsupported("Pasted lesson content is replaced by pasting it again."),
  readField: unsupported("Pasted lesson content cannot be read field by field."),
  writeField: unsupported("Pasted lesson content cannot be changed by the agent."),
  requestVideo: unsupported("Pasted lesson content cannot request video generation."),
  getVideoStatus: unsupported("Pasted lesson content has no video jobs."),
  downloadVideo: unsupported("Pasted lesson content has no video jobs."),
};

// The generated lesson in Kyron, read and changed through Kyron MCP. Fixes
// are written scene by scene with Kyron's lock version; video is rendered by
// Kyron and checked through its captions.
function kyronSource({
  videoBlockedBy,
  writeBlockedBy,
}: {
  videoBlockedBy: QaKyronBlock | null;
  writeBlockedBy: QaKyronBlock | null;
}): LessonContentSource {
  return {
    kind: "kyron_mcp",
    readable: true,
    writable: writeBlockedBy === null,
    supportsVideo: videoBlockedBy === null,
    writeBlockedBy,
    videoBlockedBy,
    // One read gives both QA's packet and the person's review copy, so both
    // describe the same state of the course.
    async readLesson(lesson, options) {
      const draftId = requireDraftId(lesson);
      const records = await readKyronLessonRecords(draftId, options?.forReview ? "review.view" : "qa.read");
      const data = parseKyronLessonData(records);

      if (data.status !== "done") {
        throw new ContentSourceUnavailableError(
          `Kyron is still working on draft ${draftId} (${data.status}). Re-run the check once it is done.`,
        );
      }

      return { ...mapKyronLesson(data), review: mapCourseReview(records), references: await workspaceReferences(lesson) };
    },
    readField: (lesson, activityId, fieldPath) => readKyronField(requireDraftId(lesson), activityId, fieldPath),
    async writeField(lesson, activityId, fieldPath, value) {
      const connection = kyronConnectionProblem(writeBlockedBy);

      if (connection) {
        throw new ContentSourceUnavailableError(`Writing to this Kyron draft is not allowed: ${connection}`);
      }

      if (writeBlockedBy) {
        throw new ContentSourceUnavailableError(`Writing to this Kyron draft is turned off on this site (${writeBlockedBy}).`);
      }

      await writeKyronField(requireDraftId(lesson), activityId, fieldPath, value);
    },
    async requestVideo(lesson) {
      if (videoBlockedBy) {
        throw new ContentSourceUnavailableError(videoOffReason(videoBlockedBy));
      }

      return requestKyronRender(requireDraftId(lesson));
    },
    // Without write permission nothing is repaired; the check still runs.
    repairBeforeRender: async (lesson) => (writeBlockedBy ? [] : repairFormatPagesForRender(lesson)),
    async renderBlockers(lesson) {
      // Read directly rather than through readLesson, whose "Kyron is still
      // working" error would stop the run instead of trying again.
      const review = mapCourseReview(await readKyronLessonRecords(requireDraftId(lesson)));

      return renderBlockers(review, { qaMayRepair: writeBlockedBy === null });
    },
    readVideoBaseline: async (lesson) => ({ staleFailures: (await readKyronFailedVideos(requireDraftId(lesson))).map(String) }),
    readScenePicture: (activityId, sceneId) => readScenePicture(Number(activityId), sceneId, "qa.read"),
    async redrawScenePicture(activityId, part, sceneId) {
      const connection = kyronConnectionProblem(writeBlockedBy);

      if (writeBlockedBy) {
        throw new ContentSourceUnavailableError(
          `Redrawing a picture is not allowed: ${connection ?? `writing to this Kyron draft is turned off on this site (${writeBlockedBy}).`}`,
        );
      }

      return requestScenePictureRedraw(Number(activityId), part, Number(sceneId));
    },
    async getVideoStatus(lesson, _jobId, pollState, options) {
      const draftId = requireDraftId(lesson);
      const result = await readKyronRenderStatus(draftId, toRenderMemory(pollState), options);
      const next = { pollState: toPollState(result.memory) };

      // Kyron's reason costs a REST call: only for a failure that counts.
      return result.status.status === "failed"
        ? {
            status: "failed",
            message: options?.resultCounts === false ? result.status.message : await withKyronReason(draftId, result.status.message),
            activityIds: result.status.activityIds.map(String),
            ...next,
          }
        : { ...result.status, ...next };
    },
    downloadVideo: unsupported("Kyron videos are checked through their captions."),
    readRenderedNarration: (lesson) => readKyronCaptions(requireDraftId(lesson)),
  };
}

// The run's stored poll state as Kyron render memory. It is stored JSON, so
// every field is checked; light checks need both of their fields intact,
// otherwise the next check reads every activity in full.
function toRenderMemory(pollState: VideoPollState | null | undefined): KyronRenderMemory {
  const memory: KyronRenderMemory = {
    staleFailures: (Array.isArray(pollState?.staleFailures) ? pollState.staleFailures : []).map(Number).filter(Number.isSafeInteger),
    sawRendering: pollState?.sawRendering === true,
    staleWaits: typeof pollState?.staleWaits === "number" && Number.isSafeInteger(pollState.staleWaits) ? pollState.staleWaits : 0,
  };
  const renderingIds = parseIds(pollState?.renderingIds);
  const since = pollState?.checksSinceFull;

  return renderingIds && typeof since === "number" && Number.isSafeInteger(since) && since >= 0
    ? { ...memory, checksSinceFull: since, renderingIds }
    : memory;
}

function toPollState(memory: KyronRenderMemory): VideoPollState {
  return {
    staleFailures: memory.staleFailures.map(String),
    sawRendering: memory.sawRendering,
    staleWaits: memory.staleWaits,
    ...(memory.checksSinceFull !== undefined ? { checksSinceFull: memory.checksSinceFull } : {}),
    ...(memory.renderingIds ? { renderingIds: memory.renderingIds.map(String) } : {}),
  };
}

// Activity ids, or null when any entry is not one.
function parseIds(value: unknown): number[] | null {
  if (!Array.isArray(value)) {
    return null;
  }

  const ids = value.map((item) => (typeof item === "string" && /^\d+$/.test(item) ? Number(item) : NaN));

  return ids.every((id) => Number.isSafeInteger(id) && id > 0) ? ids : null;
}

// Kyron's draft status names the scene that failed (for example "Could not
// start avatar video generation for scene 611410"); only its REST API reports
// it. Left out when it cannot be read.
async function withKyronReason(draftId: number, message: string): Promise<string> {
  try {
    const collection = await getKyronLessonCollection(draftId);
    const reason = collection.status === "error" ? collection.status_message.trim() : "";

    return reason ? `${message} Kyron says: "${reason}".` : message;
  } catch {
    return message;
  }
}

// QA_KYRON_WRITES / QA_KYRON_VIDEO: "off", "test-only" (drafts named
// "[QA Test] …") or "all". Unset or empty means "all" (since Nov 13, 2026):
// QA fixes every course and renders it once a person approves it. An explicit
// "off" stays the kill switch, and any other value counts as off.
function allowedFor(lesson: QaLesson, variable: "QA_KYRON_WRITES" | "QA_KYRON_VIDEO"): boolean {
  const mode = process.env[variable]?.trim() || "all";

  if (mode === "all") {
    return true;
  }

  return mode === "test-only" && lesson.title.startsWith(TEST_CONTENT_PREFIX);
}

async function workspaceReferences(lesson: QaLesson, known?: DraftWorkspace) {
  if (!lesson.workspaceId) {
    return [];
  }

  const workspace = known ?? (await requireWorkspace(lesson));

  return loadWorkspaceReferences({
    ownerId: lesson.ownerId,
    sourceText: workspace.sourceText,
    workspaceId: workspace.id,
  });
}

async function requireWorkspace(lesson: QaLesson): Promise<DraftWorkspace> {
  const workspace = lesson.workspaceId
    ? await getDraftWorkspaceById(lesson.workspaceId, lesson.ownerId)
    : null;

  if (!workspace) {
    throw new ContentSourceUnavailableError("The draft workspace for this QA run no longer exists.");
  }

  return workspace;
}

function requireDraftId(lesson: QaLesson): number {
  if (!lesson.kyronLessonId) {
    throw new ContentSourceUnavailableError("This QA record is not linked to a Kyron draft.");
  }

  return lesson.kyronLessonId;
}

function unsupported(message: string) {
  return (): never => {
    throw new ContentSourceUnavailableError(message);
  };
}
