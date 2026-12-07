import type {
  KyronCourseReview,
  QaActivity,
  QaContentVersionDetail,
  QaEvaluatorId,
  QaLessonContent,
  QaReference,
  QaRun,
  QaStepKind,
} from "@/types/api";

export type ScriptEvaluatorId = Exclude<QaEvaluatorId, "media" | "pictures" | "human">;

// Work the pipeline still has to do for a run, processed one step per tick.
export type QaStep =
  | { kind: "snapshot" }
  | { kind: "check"; evaluator: ScriptEvaluatorId; activityIds: string[] | null }
  | { kind: "decide" }
  | { kind: "revise" }
  | { kind: "verify" }
  | { kind: "recheck" }
  | { kind: "video_request" }
  | { kind: "video_poll"; attempt: number }
  | { kind: "media_check" }
  | { kind: "finalize" }
  | { kind: "pictures"; attempt: number };

// One scene picture of a generated Kyron course, through the picture check
// (scene-pictures.ts): waiting to be looked at; clean; showing stray text, its
// redraw to be asked for in the next step (saved first, so an interrupted
// step never asks twice); being redrawn by Kyron; flagged for a person (still
// showing it after the redraw, or not redrawn); or not checked (no picture to
// read, or the reads and checks kept failing).
export type PictureCheck = {
  activityId: string;
  sceneId: string;
  // The activity's video part the scene is in, as Kyron names it ("lecture_video").
  part: string;
  title: string | null;
  status: "pending" | "clean" | "redraw_due" | "redrawing" | "flagged" | "unchecked";
  redraws: number;
  // Reads or checks of this picture that failed.
  failures: number;
  // What the check saw (a flagged picture's finding quotes it).
  problem: string | null;
  // The picture's bytes' SHA-256 when it showed stray text: a redraw is done
  // when Kyron serves a different picture. Never its link.
  redrawnFrom: string | null;
  // When Kyron was asked to redraw it (ISO time).
  redrawRequestedAt: string | null;
};

// Every step kind is one the page knows how to place.
type AssertStepKinds<T extends QaStepKind> = T;
export type StoredStepKind = AssertStepKinds<QaStep["kind"]>;

export type StoredQaRun = QaRun & {
  pendingSteps: QaStep[];
  lease: { token: string; expiresAt: number } | null;
  // Consecutive failures of the step at the head of pendingSteps.
  stepFailures: number;
  // Fields written by the current revision round, re-checked by "recheck".
  patchedFields: Array<{ activityId: string; fieldPath: string }>;
  videoJobId: string | null;
  mediaFilePath: string | null;
  // Changes written by the last revision round, waiting for the verifier.
  unverifiedChanges?: AppliedChange[];
  // Video renders requested for this run (at most two: render and re-render).
  videoRequests?: number;
  // Saved just before Kyron is asked to render, so an interrupted request is
  // never sent twice.
  videoRequestStartedAt?: string | null;
  // Set once a status check found the requested render in progress. Until
  // then a finished result may still be the previous render's.
  videoRenderSeen?: boolean;
  videoPollState?: VideoPollState | null;
  // When the next step may run, if the last step left the run waiting (a
  // render check); null otherwise.
  nextStepAt?: number | null;
  // Claims since the run was last released. Two in a row mean the earlier
  // attempt never finished (stopped by the platform or past its lease).
  claimsWithoutRelease?: number;
  // Revision rounds run so far (failed ones included). Kyron lesson runs fix
  // minor findings only in the first round and stop retrying after a cap, so
  // fix-and-recheck can never loop.
  revisionRounds?: number;
  // When a pass started this stopped check again after Kyron was connected:
  // a pass running at the same time skips it, so a course gets one new check.
  restartClaimedAt?: string | null;
  // The scene picture check, while it runs and after (Kyron lesson runs).
  pictureChecks?: PictureCheck[];
};

// What a content source keeps between the status checks of one render. For
// Kyron: the activities whose video had already failed before the request,
// until they are seen rendering again, so an old error is not read as this
// render's; whether other videos were seen rendering; how many checks in a
// row only those old errors were left; how many light checks in a row there
// were since every activity was read in full; and the activities last seen
// rendering on a video part.
export type VideoPollState = {
  staleFailures: string[];
  sawRendering?: boolean;
  staleWaits?: number;
  checksSinceFull?: number;
  renderingIds?: string[];
};

export type AppliedChange = {
  activityId: string | null;
  fieldPath: string;
  before: string | null;
  after: string;
  findingIds: string[];
};

export type LessonPacket = {
  lesson: QaLessonContent;
  activities: QaActivity[];
  references: QaReference[];
  // Kyron courses: the full course for the person's review, from the same
  // read. Not part of QA's content hash.
  review?: KyronCourseReview;
};

export type QaRubricApproval = {
  domain: string;
  version: string;
  approvedBy: string;
  approvedAt: string;
};

// A content version to record; the repository assigns its id, number and time.
export type NewContentVersion = Omit<
  QaContentVersionDetail,
  "id" | "versionNumber" | "lessonTitle" | "createdAt"
>;

export type ContentVersionFilter = {
  lessonId?: string;
  target?: QaContentVersionDetail["target"];
};
