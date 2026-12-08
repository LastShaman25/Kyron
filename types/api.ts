export const COURSE_FIELD_LIMITS = {
  name: 200,
  description: 4_000,
  learningObjective: 2_000,
  audience: 1_000,
} as const;
export const COURSE_BRIEF_MAX_LENGTH = 50_000;

export const ASSET_TYPES = ["lesson", "practice", "scenario"] as const;
export const DURATIONS = [480, 900, 1800, 3600] as const;
// How long each asset should be; see lib/length-targets.ts for the minutes.
export const LENGTH_LEVELS = ["brief", "normal", "detailed"] as const;
export const UPLOAD_CONTENT_TYPES = [
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
] as const;
export const MAX_UPLOAD_SIZE_BYTES = 250 * 1024 * 1024;
// The AI reads (extracts text from) source files up to this size; larger PDF
// and PowerPoint files can still go to Kyron as the course material.
export const MAX_AI_SOURCE_SIZE_BYTES = 50 * 1024 * 1024;
export const KYRON_AVAILABILITIES = [
  "available",
  "unavailable",
  "unknown",
] as const;
export const DRAFT_WORKSPACE_STATUSES = [
  "editing",
  "submitting",
  "submitted",
  "error",
] as const;
export const SOURCE_FILE_USAGES = [
  "ai_input",
  "kyron_attachment",
] as const;

export type AssetType = (typeof ASSET_TYPES)[number];
export type Duration = (typeof DURATIONS)[number];
export type LengthLevel = (typeof LENGTH_LEVELS)[number];
// The three content types the length targets cover.
export type AssetKind = "video" | "activity" | "practice";
export type UploadContentType = (typeof UPLOAD_CONTENT_TYPES)[number];
export type DraftStatus = "started" | "done" | "error";
export type KyronAvailability =
  (typeof KYRON_AVAILABILITIES)[number];
export type DraftWorkspaceStatus =
  (typeof DRAFT_WORKSPACE_STATUSES)[number];
export type SourceFileUsagePurpose =
  (typeof SOURCE_FILE_USAGES)[number];
export type SourceFileUsageState = "active" | "historical";

export const UPLOAD_CONTENT_TYPE_BY_EXTENSION: Record<
  ".pdf" | ".pptx",
  UploadContentType
> = {
  ".pdf": "application/pdf",
  ".pptx":
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export type CourseSetup = {
  name: string;
  description: string;
  learningObjective: string;
  audience: string;
  assetType: AssetType;
  duration: Duration;
};

export type KyronFolderPathItem = {
  id: number;
  name: string;
};

export type KyronDestination = {
  folderId: number | null;
  path: KyronFolderPathItem[];
};

export type GenerateCourseSetupRequest = {
  workspaceId: string;
};

export type GenerateCourseSetupResponse = {
  workspace: DraftWorkspace;
};

export type CreateDraftRequest = CourseSetup & {
  alignmentContentSignedId?: string;
  assetFolderId?: number;
};

export type SignUploadRequest = {
  filename: string;
  byteSize: number;
  checksum: string;
  contentType: UploadContentType;
};

export type SignUploadResponse = {
  signedId: string;
  upload: {
    url: string;
    headers: Record<string, string>;
  };
};

export type Draft = {
  id: number;
  name: string;
  status: DraftStatus;
  statusMessage: string;
  previewUrl: string;
  editorUrl: string;
  createdAt: string;
  updatedAt: string;
  // How Kyron's build is going, from the app's own checks. Only on a single
  // draft's status response, and only while Kyron is building or failed.
  generation?: DraftGeneration;
};

// What a read-only check of a Kyron build found.
export type KyronBuildCheck = {
  checkedAt: string;
  // Kyron MCP's view of the collection: started, done or error.
  collectionStatus: string;
  lessonId: number;
  activityCount: number;
  // Activities whose status shows an error, with the video parts that failed.
  failed: Array<{
    activityId: number;
    sectionId: number | null;
    name: string;
    parts: string[];
    failedScenes: number;
  }>;
};

export type DraftGeneration = {
  // Building far longer than Kyron's usual 5-15 minutes with no progress.
  stalled: boolean;
  stallLimitMinutes: number;
  minutesSinceProgress: number;
  // The last read-only check of the build, or null before the first.
  check: KyronBuildCheck | null;
};

export type ManagedDraft = Draft & {
  assetType: AssetType;
  kyronAvailability: KyronAvailability;
  kyronCheckedAt: string | null;
  createdBy: {
    id: string;
    name: string;
    email: string;
  };
  recordCreatedAt: string;
  recordUpdatedAt: string;
};

export type DraftWorkspace = CourseSetup & {
  id: string;
  status: DraftWorkspaceStatus;
  statusMessage: string;
  sourceText: string;
  videoFormat: VideoFormat;
  kyronDraftId: number | null;
  submittedAt: string | null;
  kyronDestination: KyronDestination;
  courseSetupCalibration: CourseSetupCalibration | null;
  createdBy: {
    id: string;
    name: string;
    email: string;
  };
  recordCreatedAt: string;
  recordUpdatedAt: string;
};

export type CourseSetupReviewStatus = "needs_review" | "reviewed";
export type CourseSetupReviewResult =
  | "approved_as_is"
  | "edited_and_approved";

export type CourseSetupCalibration = {
  generatedSetup: CourseSetup;
  generatedAt: string;
  promptVersion: string;
  model: string;
  reviewRequired: boolean;
  reviewStatus: CourseSetupReviewStatus;
  reviewResult: CourseSetupReviewResult | null;
  reviewedSetup: CourseSetup | null;
  reviewedBy: {
    id: string;
    name: string;
    email: string;
  } | null;
  reviewedAt: string | null;
  submittedSetup: CourseSetup | null;
  submittedAt: string | null;
  kyronDraftId: number | null;
  includeInCalibration: boolean;
  calibrationSelectedBy: {
    id: string;
    name: string;
    email: string;
  } | null;
  calibrationSelectedAt: string | null;
};

export type DraftWorkspaceSummary = Pick<
  DraftWorkspace,
  | "id"
  | "name"
  | "assetType"
  | "duration"
  | "status"
  | "statusMessage"
  | "kyronDraftId"
  | "submittedAt"
  | "recordCreatedAt"
  | "recordUpdatedAt"
>;

export type UpdateDraftWorkspaceRequest = Partial<
  CourseSetup & {
    sourceText: string;
    videoFormat: VideoFormat;
  }
>;

// The brand template for a draft's videos: background, opening and closing page.
export const VIDEO_FORMATS = ["cpe", "stevens"] as const;
export type VideoFormat = (typeof VIDEO_FORMATS)[number];
export const VIDEO_FORMAT_LABELS: Record<VideoFormat, string> = { cpe: "CPE", stevens: "Stevens" };

export type UpdateKyronDestinationRequest = {
  destination: KyronDestination;
};

export type SubmitDraftWorkspaceRequest = {
  includeInCalibration: boolean;
  // Submit even though the course-setup quality check has unresolved findings.
  qaOverride?: boolean;
};

export type DraftWorkspaceListResponse = {
  workspaces: DraftWorkspaceSummary[];
  pagination: PaginationMeta;
};

export type PaginationMeta = {
  page: number;
  perPage: number;
  totalCount: number;
  totalPages: number;
};

export type SourceFileType = "pdf" | "pptx" | "docx";

export type SourceFileListItem = {
  id: string;
  name: string;
  size: number;
  type: SourceFileType;
  workspaceCount: number;
  uploadedAt: string;
  updatedAt: string;
};

export type SourceFileListResponse = {
  files: SourceFileListItem[];
  pagination: PaginationMeta;
  summary: {
    totalBytes: number;
    linkedFiles: number;
  };
};

export type SourceFileUsageItem = {
  workspaceId: string;
  workspaceTitle: string;
  purpose: SourceFileUsagePurpose;
  state: SourceFileUsageState;
  linkedAt: string;
};

export type SourceFileUsageResponse = {
  usages: SourceFileUsageItem[];
};

export type WorkspaceSourceFileItem = SourceFileListItem & {
  purpose: SourceFileUsagePurpose;
  linkedAt: string;
};

export type WorkspaceSourceFileListResponse = {
  files: WorkspaceSourceFileItem[];
};

export type UpdateWorkspaceSourceFilesRequest = {
  purpose: SourceFileUsagePurpose;
  sourceFileIds: string[];
};

export type SourceFileUploadClientPayload = {
  uploadId: string;
  name: string;
  size: number;
};

export type CompleteSourceFileUploadRequest = {
  uploadId: string;
  blobUrl: string;
};

export type CompleteSourceFileUploadResponse = {
  file: SourceFileListItem;
};

export type ExtractSourceFileTextResponse = {
  file: {
    id: string;
    processingStatus: "ready";
    statusMessage: string;
    extractedAt: string;
    extractedCharacterCount: number;
  };
};

export type BatchWorkspaceStatus =
  | "setup_pending"
  | "setup_generating"
  | "setup_error"
  | "ready"
  | "submitting"
  | "generating"
  | "complete"
  | "kyron_error";

export type BatchWorkspaceItem = {
  id: string;
  sourceFile: Pick<
    SourceFileListItem,
    "id" | "name" | "size" | "type"
  > | null;
  status: BatchWorkspaceStatus;
  statusMessage: string;
  setup: CourseSetup;
  attachToKyron: boolean;
  includeInCalibration: boolean;
  kyronDestination: KyronDestination;
  kyronDraftId: number | null;
  updatedAt: string;
};

export type DraftBatch = {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  workspaces: BatchWorkspaceItem[];
};

export type DraftBatchListResponse = {
  batches: DraftBatch[];
  pagination: PaginationMeta;
};

export type DraftBatchResponse = {
  batch: DraftBatch;
};

export type CreateDraftBatchRequest = {
  name: string;
  sourceFileIds: string[];
  kyronDestination?: KyronDestination;
  // Applied to every workspace in the batch; each can change it later.
  videoFormat?: VideoFormat;
};

export type GenerateDraftBatchRequest = {
  workspaceIds?: string[];
};

export type UpdateBatchWorkspaceRequest = CourseSetup & {
  attachToKyron: boolean;
  includeInCalibration: boolean;
};

export type DraftListResponse = {
  drafts: ManagedDraft[];
  pagination: PaginationMeta;
};

export type ApiErrorCode =
  | "VALIDATION_ERROR"
  | "NOT_FOUND"
  | "CONFLICT"
  | "UPLOAD_FAILED"
  | "KYRON_UNAUTHORIZED"
  | "KYRON_NOT_FOUND"
  | "KYRON_CONFLICT"
  | "KYRON_RATE_LIMITED"
  | "KYRON_UNAVAILABLE"
  | "KYRON_INVALID_RESPONSE"
  | "REQUEST_TIMEOUT"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "RATE_LIMITED"
  | "KYRON_MCP_NOT_CONFIGURED"
  | "KYRON_MCP_NOT_CONNECTED"
  | "KYRON_MCP_TOOL_NOT_ALLOWED"
  | "KYRON_MCP_UNAVAILABLE"
  | "QA_CHECKING"
  | "QA_BLOCKED"
  | "INTERNAL_ERROR";

export type ApiErrorResponse = {
  error: {
    code: ApiErrorCode;
    message: string;
    retryable: boolean;
    fieldErrors?: Record<string, string[]>;
    requestId?: string;
  };
};

export type OrganizationResponse = {
  organization: {
    name: string;
  };
};

export type KyronAssetFolderItem = {
  id: number;
  name: string;
  parentId: number | null;
  createdAt: string;
  updatedAt: string;
};

export type KyronAssetFolderListResponse = {
  folders: KyronAssetFolderItem[];
  pagination: PaginationMeta;
};

export type CreateKyronAssetFolderRequest = {
  name: string;
  parentId?: number;
};

export type KyronAssetFolderResponse = {
  folder: KyronAssetFolderItem;
};

// Admin; Developer; User (the same as Developer, without Logs). The rules are
// in lib/roles.ts.
export type AccessRole = "admin" | "developer" | "user";

// The roles of the two built-in accounts, which sign in with the env codes.
export type BuiltInRole = Extract<AccessRole, "admin" | "developer">;

export type AccountStatus = "active" | "disabled";

export type UserRole = AccessRole;

export type WorkspaceAccount = { name: string; role: AccessRole };

export type AccessCodeSignInRequest = {
  code: string;
};

export type AccessCodeSignInResponse = {
  user: {
    name: string;
    role: AccessRole;
  };
};

// How an account signs in: the built-ins use the env codes; other accounts
// use the code the admin gave them. "none" means no code works for it now.
export type AccountSignInMethod = "env_admin" | "env_developer" | "account" | "none";

// An account on the Accounts page. Codes and their hashes are never included.
export type AccountItem = {
  id: string;
  name: string;
  email: string | null;
  role: AccessRole;
  status: AccountStatus;
  builtIn: boolean;
  signInMethod: AccountSignInMethod;
  codeSetAt: string | null;
  lastSignInAt: string | null;
  createdAt: string;
  isSelf: boolean;
};

export type AccountListResponse = {
  accounts: AccountItem[];
  // The site address put in invitations.
  invitationSiteUrl: string;
};

// Without a code, one is generated.
export type CreateAccountRequest = {
  name: string;
  email?: string | null;
  role: AccessRole;
  code?: string;
};

// Fields left out stay as they are; an empty or null email clears it.
export type UpdateAccountRequest = {
  name?: string;
  email?: string | null;
  role?: AccessRole;
  status?: AccountStatus;
};

export type AccountResponse = {
  account: AccountItem;
};

export type NewAccountCodeRequest = {
  code?: string;
};

// The only response that carries a code. It is shown once and never stored.
export type AccountCodeResponse = {
  account: AccountItem;
  code: string;
  signInUrl: string;
};

export type KyronMcpConnectionStatus =
  | {
      status: "not_configured";
      redirectUri: string;
    }
  | {
      status: "disconnected";
      clientId: string;
      redirectUri: string;
    }
  | {
      status: "connected";
      clientId: string;
      redirectUri: string;
      scope: string;
      connectedAt: string;
      connectedBy: string;
      accessTokenExpiresAt: string | null;
      canRefresh: boolean;
    };

export type KyronMcpConnectionResponse = {
  connection: KyronMcpConnectionStatus;
};

export type KyronMcpToolAnnotations = {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
};

export type KyronMcpToolSummary = {
  name: string;
  title: string | null;
  description: string | null;
  inputSchema: unknown;
  outputSchema: unknown;
  annotations: KyronMcpToolAnnotations | null;
  explorerAllowed: boolean;
  // How the QA harness uses the tool; null when it never calls it.
  qaUse: KyronToolQaUse | null;
};

export type KyronToolQaUse = "reads" | "writes" | "renders" | "forbidden";

// What the QA agent may do with one field of a Kyron lesson.
export type KyronFieldAccess = "qa_fixes" | "qa_reads" | "not_checked";

export type KyronContentField = {
  // Matches KyronRevisionChange.key when QA can revise the field.
  key: string | null;
  label: string;
  value: string | null;
  access: KyronFieldAccess;
};

export type KyronContentScene = {
  id: string;
  part: string;
  partLabel: string;
  layout: string | null;
  fields: KyronContentField[];
  hasVideo: boolean;
  hasCaptions: boolean;
};

export type KyronContentActivity = {
  id: string;
  name: string;
  type: string;
  typeLabel: string;
  sectionId: number | null;
  // Kyron's status for the activity ("ok", "error", …), and the video parts
  // whose render or scenes failed.
  kyronStatus: string | null;
  failedVideoParts: string[];
  fields: KyronContentField[];
  scenes: KyronContentScene[];
  options: Array<{ id: string; text: string; correct: boolean }>;
  modelAnswers: string[];
  questionBank: string[];
  knowledge: Array<{ knowledge: string; misconceptions: string[] }>;
};

export type KyronContentSection = {
  id: number;
  position: number;
  topic: string | null;
  objectives: string[];
  understandings: string[];
  essentialQuestions: string[];
};

export type KyronLessonMisconception = { name: string; description: string | null; targetActivityId: number | null };

export type KyronDraftContentResponse = {
  draftId: number;
  name: string;
  status: string;
  lockVersion: number;
  readAt: string;
  lessonFields: KyronContentField[];
  presentation: Array<{ label: string; value: string }>;
  misconceptions: KyronLessonMisconception[];
  sections: KyronContentSection[];
  activities: KyronContentActivity[];
  vocabulary: Array<{ id: string; term: KyronContentField; definition: KyronContentField }>;
  publishCheck: Array<{ name: string; activityCount: number }>;
  toolsCalled: string[];
};

// The full course as the person checks it before approving ("Check content
// & scenes"), copied field by field from QA's read of Kyron: named fields
// only, never a link. Kept on QA's snapshot, so what is approved is what QA
// checked.
export type KyronCourseReview = {
  // Name, Description, Audience, Objective, Intended time, Lesson type.
  lessonFields: Array<{ label: string; value: string | null }>;
  // Kyron's presentation settings, without its own editor state.
  presentation: Array<{ label: string; value: string }>;
  sections: KyronContentSection[];
  misconceptions: KyronLessonMisconception[];
  vocabulary: Array<{ id: string; term: string; definition: string | null }>;
  activities: KyronReviewActivity[];
  // The layouts the lesson's theme can draw (Kyron's names and labels), read
  // with the course. Absent when Kyron did not say, and on older reviews. Not
  // part of the review's fingerprint.
  themeLayouts?: Array<{ name: string; label: string }>;
};

export type KyronReviewActivity = {
  id: string;
  name: string;
  kyronType: string;
  typeLabel: string;
  sectionId: number | null;
  // The activity's script; only when it has no scenes (otherwise the scenes
  // carry the narration).
  script: string | null;
  question: string | null;
  // A choice question's explanation, or an open question's model answer.
  explanation: string | null;
  modelAnswer: string | null;
  options: Array<{ id: string; text: string; correct: boolean }>;
  modelAnswers: string[];
  questionBank: string[];
  knowledge: Array<{ knowledge: string; misconceptions: string[] }>;
  scenes: KyronReviewScene[];
};

export type KyronReviewScene = {
  id: string;
  part: string;
  partLabel: string;
  title: string | null;
  onScreenText: string | null;
  narration: string | null;
  // Kyron's scene setup, as stored (for example "full_bleed_image", "circular", "cover").
  layout: string | null;
  avatarStyle: string | null;
  imageFit: string | null;
  // The CPE/Stevens template's opening or closing page.
  formatPage: "opening" | "closing" | null;
  // What Kyron changes on its own; left out of the review's fingerprint.
  media: { hasPicture: boolean; generationFailed: boolean };
};

export type KyronRevisionKind = "qa_applied" | "qa_approved" | "qa_proposed" | "kyron_read" | "outside_change";

export type KyronRevisionFinding = {
  id: string;
  severity: QaSeverity;
  criterionId: string;
  criterionTitle: string;
  status: QaFindingStatus;
  observedText: string | null;
  expectedBehavior: string;
  rationale: string;
  decision: QaFinding["decision"];
};

export type KyronRevisionChange = {
  key: string;
  location: string;
  before: string | null;
  after: string;
  rationale: string;
  findings: KyronRevisionFinding[];
  // For a proposal: the later QA version that applied the same text.
  appliedInVersion: number | null;
};

export type KyronRevisionVersion = {
  id: string;
  versionNumber: number;
  kind: KyronRevisionKind;
  author: string;
  model: string | null;
  summary: string;
  runId: string | null;
  createdAt: string;
  changes: KyronRevisionChange[];
};

export type KyronDraftRevisionsResponse = {
  draftId: number;
  lessonTitle: string | null;
  latestRunId: string | null;
  versions: KyronRevisionVersion[];
};

export type KyronContentDraftSummary = {
  draftId: number;
  name: string;
  status: string;
  available: boolean;
  updatedAt: string | null;
  qaChangesApplied: number;
  qaChangesProposed: number;
  latestRunId: string | null;
  latestRunAt: string | null;
};

export type KyronContentDraftListResponse = {
  drafts: KyronContentDraftSummary[];
};

export type KyronMcpCapabilityManifest = {
  fetchedAt: string;
  server: {
    name: string;
    version: string;
    title: string | null;
  } | null;
  instructions: string | null;
  capabilities: unknown;
  tools: KyronMcpToolSummary[];
};

export type KyronMcpToolCallRequest = {
  name: string;
  arguments: Record<string, unknown>;
};

export type KyronMcpContentItem =
  | { type: "text"; text: string }
  | { type: "image" | "audio"; mimeType: string; byteLength: number }
  | {
      type: "resource_link";
      uri: string;
      name: string | null;
      mimeType: string | null;
    }
  | {
      type: "resource";
      uri: string;
      mimeType: string | null;
      text: string | null;
      byteLength: number | null;
    }
  | { type: "unknown"; raw: unknown };

export type KyronMcpToolCallResponse = {
  result: {
    isError: boolean;
    content: KyronMcpContentItem[];
    structuredContent: unknown;
    truncated: boolean;
  };
  durationMs: number;
};

export type KyronClientMetadataSetup = {
  clientId: string | null;
  // The deployed app serves the client file itself; nothing to host.
  selfHosted: boolean;
  redirectUri: string;
  documentJson: string;
};

export type QaDomain = "cpe" | "hs-ai";

export type QaActivityType =
  | "instruction"
  | "question"
  | "conversation"
  | "scenario"
  | "reflection"
  | "other";

export type QaQuestion = {
  prompt: string;
  options: Array<{ id: string; text: string }>;
  answerKey: string[];
  rationale: string | null;
};

export type QaMediaReference = {
  kind: "video" | "image" | "audio" | "other";
  description: string | null;
  url: string | null;
};

// One scene of a Kyron video: what is shown and what the avatar says.
export type QaScene = {
  id: string;
  part: string;
  title: string | null;
  onScreenText: string | null;
  narration: string | null;
  hasVideo: boolean;
  // The scene's setup in Kyron; absent in snapshots taken before it was read.
  layout?: string | null;
  avatarStyle?: string | null;
  hasImage?: boolean;
  generationFailed?: boolean;
};

export type QaVocabularyTerm = {
  id: string;
  term: string;
  definition: string | null;
};

export type QaActivity = {
  id: string;
  title: string | null;
  type: QaActivityType;
  narration: string | null;
  onScreenText: string | null;
  question: QaQuestion | null;
  tutorGuidance: string | null;
  media: QaMediaReference[];
  // Kyron content: fixes target scenes and vocabulary terms directly, while
  // narration and onScreenText are their joined text for the checks.
  scenes?: QaScene[];
  terms?: QaVocabularyTerm[];
  // Fields the source derives and cannot write.
  readOnlyFields?: string[];
  // Kyron content: the raw activity type and the section (topic) it belongs to.
  kyronType?: string;
  sectionId?: string;
  // Kyron conversations: one learner turn per question-bank item.
  learnerTurns?: number;
};

// A Kyron lesson section: one topic with its learning objectives.
export type QaLessonSection = {
  id: string;
  topic: string | null;
  objectives: string[];
};

export type QaLessonContent = {
  title: string;
  description: string | null;
  audience: string | null;
  learningObjectives: string[];
  durationSeconds: number | null;
  assetType: string | null;
  // Kyron content: the lesson's sections (topics), in order.
  sections?: QaLessonSection[];
};

export type QaReference = {
  title: string;
  text: string;
  // "request": a short prompt with no source file, which names the topic and
  // audience but is no source to check claims against. "material": pasted
  // source text or an uploaded file. Older snapshots have none (see
  // server/qa/reference-kinds.ts).
  kind?: "request" | "material";
};

export type QaMissingField = {
  activityId: string | null;
  field: string;
};

export type QaRunTarget = "course_setup" | "lesson";

export type QaContentSourceKind = "manual" | "kyron_mcp" | "workspace_setup";

// Why QA may not write to or render a Kyron course: the site switch that
// stops it (named), no Kyron connection at all, or a Kyron connection
// without write permission.
export type QaKyronBlock = "QA_KYRON_WRITES" | "QA_KYRON_VIDEO" | "kyron_not_connected" | "kyron_access";

// Why a run stopped, when connecting Kyron lets it start again: Kyron was
// not connected, or its saved sign-in no longer worked.
export type QaStopCause = "kyron_sign_in";

// What happens next to a check stopped for the Kyron sign-in. on_connect:
// it starts again by itself once the admin connects Kyron; starting: Kyron
// was connected since, and QA starts it again within minutes; replaced: a
// newer check of the course exists; run_again: it stopped too long ago to
// start by itself, so a person uses Run QA again.
export type QaKyronRestart = "on_connect" | "starting" | "replaced" | "run_again";

export type QaLessonSnapshot = {
  id: string;
  lessonId: string;
  source: QaContentSourceKind;
  contentHash: string;
  createdAt: string;
  createdBy: string;
  lesson: QaLessonContent;
  activities: QaActivity[];
  references: QaReference[];
  missingFields: QaMissingField[];
  // Kyron courses: the full course as the person reviews it, and its
  // fingerprint without what Kyron changes on its own. Absent on snapshots
  // taken before the review was kept, and on other sources.
  review?: KyronCourseReview;
  reviewHash?: string;
  // Server only: the review could not be filled in for such an older check
  // (the course changed since), so the course is not read from Kyron again.
  reviewUnavailable?: true;
};

export type QaLesson = {
  id: string;
  title: string;
  domain: QaDomain;
  workspaceId: string | null;
  ownerId: string;
  kyronLessonId: number | null;
  createdAt: string;
  createdBy: string;
  latestSnapshotId: string | null;
  latestRunId: string | null;
};

// The kinds of work a QA run does, one step at a time. The page uses the
// current one to say where the work is (Course Studio or Kyron).
export type QaStepKind =
  | "snapshot"
  | "check"
  | "decide"
  | "revise"
  | "verify"
  | "recheck"
  | "video_request"
  | "video_poll"
  | "media_check"
  | "finalize"
  // Looking at each scene's picture for stray text, and waiting while Kyron
  // redraws one that has it.
  | "pictures";

export type QaRunStage =
  | "queued"
  | "snapshot"
  | "checking"
  | "repairing"
  | "video"
  | "media_check"
  | "awaiting_approval"
  | "passed"
  | "changes_proposed"
  | "incomplete"
  | "escalated"
  | "verified"
  | "blocked"
  | "error";

export type QaEvaluatorId =
  | "course_setup"
  | "structural"
  | "length"
  | "alignment"
  | "assessment"
  | "fidelity"
  | "consistency"
  | "media"
  // The scene picture check of a generated Kyron course.
  | "pictures"
  | "human";

export type QaCheckStatus =
  | "pass"
  | "fail"
  | "needs_review"
  | "not_tested"
  | "not_applicable";

export type QaSeverity = "critical" | "major" | "minor";

export type QaCheckResult = {
  id: string;
  criterionId: string;
  evaluator: QaEvaluatorId;
  activityId: string | null;
  status: QaCheckStatus;
  summary: string;
  snapshotId: string;
  checkedAt: string;
};

export type QaEvidence = {
  kind: "reference" | "lesson" | "transcript" | "rule" | "model";
  label: string;
  quote: string;
};

export type QaPatchProposal = {
  activityId: string | null;
  fieldPath: string;
  currentValue: string;
  proposedValue: string;
  rationale: string;
  protectedField: boolean;
};

export type QaFindingStatus =
  | "open"
  | "fixed"
  | "escalated"
  | "accepted"
  | "rejected"
  | "waived";

export type QaFinding = {
  id: string;
  snapshotId: string;
  criterionId: string;
  evaluator: QaEvaluatorId;
  activityId: string | null;
  fieldPath: string | null;
  severity: QaSeverity;
  status: QaFindingStatus;
  observedText: string | null;
  expectedBehavior: string;
  rationale: string;
  evidence: QaEvidence[];
  retest: string;
  proposedPatch: QaPatchProposal | null;
  proposalAttempted: boolean;
  repairAttempts: number;
  escalationReason: string | null;
  decision: {
    outcome: "accepted" | "rejected" | "waived";
    reason: string;
    decidedBy: string;
    decidedAt: string;
  } | null;
  createdAt: string;
};

export type QaRunEvent = {
  at: string;
  level: "info" | "warn" | "error";
  message: string;
};

export type QaUsage = {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
};

export type QaHumanCheck = {
  criterionId: string;
  title: string;
  status: "pending" | "pass" | "fail";
  note: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
};

export type QaMediaCheck = {
  fileName: string;
  byteSize: number;
  source: "upload" | "kyron_mcp";
  status: "pending" | "checked" | "failed";
  transcript: string | null;
  message: string | null;
};

export type QaRun = {
  id: string;
  lessonId: string;
  workspaceId: string | null;
  ownerId: string;
  target: QaRunTarget;
  snapshotId: string | null;
  domain: QaDomain;
  rubricVersion: string;
  rubricApproved: boolean;
  source: QaContentSourceKind;
  stage: QaRunStage;
  stageMessage: string;
  checks: QaCheckResult[];
  findings: QaFinding[];
  humanChecks: QaHumanCheck[];
  media: QaMediaCheck | null;
  events: QaRunEvent[];
  usage: QaUsage;
  usageByPurpose: Record<string, QaUsage>;
  tokenBudget: number;
  audit: {
    required: boolean;
    sampledAt: string | null;
    outcome: "pending" | "pass" | "defect_found" | null;
    note: string | null;
    decidedBy: string | null;
    decidedAt: string | null;
  };
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  completedAt: string | null;
  // A person's go-ahead to render video; null until QA has finished.
  renderApproval?: QaRenderApproval | null;
  // Measured lengths per asset and per topic, from the length check.
  lengths?: QaLengthReport | null;
  // The CPE or Stevens video format, applied in Kyron before this check read
  // the template; null for runs that do not read a generated Kyron lesson.
  videoFormat?: QaVideoFormatResult | null;
  // Video renders requested for this run so far.
  videoRequests?: number;
  // How the latest render ended; null while one runs, before any, and on
  // runs from before Dec 2026.
  renderOutcome?: QaRenderOutcome | null;
  // When the stage or its message last changed: the start of the current step.
  // A render keeps one message across its checks, so this is when it began.
  stageSince?: string;
  // When the run last went from idle to having work queued; null when idle.
  busySince?: string | null;
  // The step at the head of the queue, or null when nothing is queued.
  currentStep?: QaStepKind | null;
  // Set on a stopped run that connecting Kyron starts again; null otherwise.
  stopCause?: QaStopCause | null;
};

// How a video render in Kyron ended, as QA's render checks saw it.
export type QaRenderOutcome = {
  // done: Kyron rendered every narrated video; failed: it could not render
  // some (failedActivityIds names them when Kyron did); unfinished: the render
  // did not finish in time, or its status could not be read; not_sent: the
  // request failed, so Kyron may not have taken it.
  status: "done" | "failed" | "unfinished" | "not_sent";
  // Which render of the run: 1 the first, 2 the re-render after a narration fix.
  render: number;
  at: string;
  failedActivityIds: string[];
  // The copy of the course QA had checked when this render was requested: a
  // newer one on the run means QA changed the course after this render.
  snapshotId: string | null;
};

export type QaVideoFormatResult = {
  format: VideoFormat;
  // incomplete: the background is in, but a page has no place or is missing.
  status: "applied" | "already_applied" | "incomplete" | "skipped" | "failed";
  message: string | null;
  at: string;
};

export type QaRenderApproval = {
  status: "pending" | "approved";
  requestedAt: string;
  // The snapshot QA last checked; approval is refused if Kyron changed since.
  snapshotId: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  // Renders this approval covers: the first and one re-render after a fix.
  rendersAllowed: number;
  // Set when approved while video rendering is turned off.
  renderingOff?: boolean;
};

export type QaAssetLength = {
  activityId: string;
  title: string | null;
  sectionId: string | null;
  kind: AssetKind;
  minutes: number;
  method: "narration_estimate" | "activity_estimate" | "question_estimate";
};

// One topic's video: all of its video assets played back to back.
export type QaTopicVideoLength = {
  sectionId: string | null;
  topic: string | null;
  minutes: number;
  category: LengthLevel;
};

export type QaLengthReport = {
  level: LengthLevel | null;
  assets: QaAssetLength[];
  topicVideos: QaTopicVideoLength[];
};

export type QaRunSummary = Pick<
  QaRun,
  "id" | "source" | "target" | "stage" | "stageMessage" | "domain" | "workspaceId" | "createdAt" | "completedAt"
> & {
  title: string;
  blockingFindings: number;
  totalFindings: number;
  // The step at the head of the queue, or null when nothing is queued.
  currentStep: QaStepKind | null;
  // When the current step or message began, for the row's running clock.
  stageSince: string;
  // Where the video being checked came from, for the row's wording.
  media: Pick<QaMediaCheck, "source"> | null;
};

export type QaRunListResponse = {
  runs: QaRunSummary[];
};

export type QaWorkspaceQaResponse = {
  setup: QaRunDetailResponse | null;
  lesson: QaRunDetailResponse | null;
};

export type QaLessonContentRequest = {
  packet: unknown;
};

export type QaRunDetailResponse = {
  run: QaRun;
  lesson: QaLesson;
  snapshot: QaLessonSnapshot | null;
  contentWritable: boolean;
  // Why QA cannot write to the Kyron course; null when it can, and for
  // content QA never writes to.
  writeBlockedBy: QaKyronBlock | null;
  pendingStepCount: number;
  // Milliseconds until the next step may run while the run waits on outside
  // work, such as a video render; null when nothing waits.
  nextStepInMs: number | null;
  // Whether a video can be uploaded for the narration check here (not on
  // the deployed site, which keeps no files).
  mediaUploadAvailable: boolean;
  // Whether approving would render the videos (the switches and the Kyron
  // connection allow it), and why not; null when it would, and for content
  // without video.
  videoRenderingOn: boolean;
  videoBlockedBy: QaKyronBlock | null;
  // For a check stopped for the Kyron sign-in (run.stopCause), what happens
  // next; null for every other run.
  kyronRestart: QaKyronRestart | null;
  criteria: QaRubricCriterion[];
  // Newest first: the version history of this run's lesson and target.
  versions: QaContentVersion[];
};

// The course content of the snapshot a person approves (or approved). Served
// on its own, once per approval snapshot, instead of with every run poll.
export type QaCourseReviewResponse = {
  runId: string;
  // The approval's snapshot and when QA read it; null before QA asks for approval.
  snapshotId: string | null;
  checkedAt: string | null;
  // null when there is no approval yet, or the course could not be filled in
  // for a check from before the review was kept.
  review: KyronCourseReview | null;
  // QA changed the course after it was approved.
  changedAfterApproval: boolean;
};

// A rendered video's state in Kyron: ready to play, failed, still rendering,
// or not rendered (no video file).
export type QaRenderedVideoStatus = "ready" | "failed" | "rendering" | "missing";

// One narrated video of the approved course, as Kyron has it now. Never a link:
// the video and its captions play through the app's own routes.
export type QaRenderedVideo = {
  activityId: string;
  part: string;
  status: QaRenderedVideoStatus;
  // Kyron's length of the activity's video, when it gives one (lectures).
  durationSeconds: number | null;
  // Caption languages Kyron has for it, for example ["en"].
  captionLanguages: string[];
};

// The rendered videos of a run's approved course, in course order, once its
// render finished.
export type QaRenderedVideosResponse = {
  runId: string;
  // The render they come from: 1 the first, 2 the re-render.
  render: number;
  readAt: string;
  videos: QaRenderedVideo[];
};

// "applied" content really is in this state; "proposed" is a revision the
// agent could not apply (pasted content, or a change that needs approval).
export type QaContentVersionStatus = "applied" | "proposed";

export type QaContentChange = {
  activityId: string | null;
  fieldPath: string;
  before: string | null;
  after: string;
  rationale: string;
  findingIds: string[];
  criterionIds: string[];
};

// Authors of the versions holding the QA agent's own changes: its fixes
// (also "…, approved by a person") and the verifier undoing one.
export const QA_REVISION_AUTHOR = "QA revision agent";
export const QA_VERIFIER_AUTHOR = "QA verifier";

export type QaContentVersion = {
  id: string;
  lessonId: string;
  lessonTitle: string;
  target: QaRunTarget;
  versionNumber: number;
  parentVersionId: string | null;
  status: QaContentVersionStatus;
  source: QaContentSourceKind;
  author: string;
  model: string | null;
  runId: string | null;
  workspaceId: string | null;
  kyronDraftId: number | null;
  contentHash: string;
  summary: string;
  changes: QaContentChange[];
  createdAt: string;
};

export type QaVersionContent = {
  lesson: QaLessonContent;
  activities: QaActivity[];
};

export type QaContentVersionDetail = QaContentVersion & {
  content: QaVersionContent;
};

export type QaContentVersionListResponse = {
  versions: QaContentVersion[];
  pagination: PaginationMeta;
};

export type QaFindingDecisionRequest = {
  outcome: "accepted" | "rejected" | "waived";
  reason: string;
};

export type QaHumanCheckRequest = {
  status: "pass" | "fail";
  note: string;
};

export type QaAuditRequest = {
  outcome: "pass" | "defect_found";
  note: string;
};

export type QaRubricCriterion = {
  id: string;
  // The rubric version that added the rule; runs from before it are not held to it.
  addedIn?: string;
  target: QaRunTarget;
  title: string;
  dimension:
    | "setup"
    | "structure"
    | "accuracy"
    | "alignment"
    | "assessment"
    | "pedagogy"
    | "consistency"
    | "media"
    | "tutor"
    | "length";
  evaluator: QaEvaluatorId;
  requirement: string;
  releaseBlocker: string;
  required: boolean;
};

export type QaRubricPack = {
  domain: QaDomain;
  name: string;
  version: string;
  audienceGuidance: string;
  criteria: QaRubricCriterion[];
  approval: {
    approvedBy: string;
    approvedAt: string;
  } | null;
};

export type QaRubricListResponse = {
  rubrics: QaRubricPack[];
};

export type QaEscalation = {
  runId: string;
  target: QaRunTarget;
  workspaceId: string | null;
  lessonTitle: string;
  domain: QaDomain;
  finding: QaFinding;
};

export type QaEscalationListResponse = {
  escalations: QaEscalation[];
};

export type QaDomainMetrics = {
  domain: QaDomain;
  lessons: number;
  runs: number;
  runsByStage: Partial<Record<QaRunStage, number>>;
  openBlockingFindings: number;
  pendingEscalations: number;
  findingsBySeverity: Record<QaSeverity, number>;
  rejectedFindings: number;
  audits: { required: number; completed: number; defectsFound: number };
  usage: QaUsage;
  averageTokensPerRun: number;
};

export type QaMetricsResponse = {
  domains: QaDomainMetrics[];
  generatedAt: string;
};

// One course moving through the production pipeline, from its course setup
// to a reviewed, rendered Kyron lesson.
export type ProductionStage =
  | "setup"
  | "generating"
  | "lesson_qa"
  | "approval"
  | "video"
  | "review"
  | "ready"
  | "blocked";

// The QA step a production job's course is on, so its row can say where the
// work happens (asking Kyron to render, Kyron rendering, checking narration).
export type ProductionJobStep = {
  kind: QaStepKind;
  source: QaContentSourceKind;
  target: QaRunTarget;
  mediaSource: QaMediaCheck["source"] | null;
};

export type ProductionJob = {
  id: string;
  workspaceId: string;
  ownerId: string;
  title: string;
  stage: ProductionStage;
  stageMessage: string;
  // What a person still has to do; empty while the pipeline works alone.
  needs: string[];
  // The running QA step, or null when no check is working. Older jobs lack it.
  currentStep?: ProductionJobStep | null;
  kyronDraftId: number | null;
  setupRunId: string | null;
  lessonRunId: string | null;
  costUsd: number;
  budgetUsd: number;
  // place: where the work was when the event happened (older events lack it).
  events: Array<{ at: string; stage: ProductionStage; message: string; place?: "kyron" | "studio" | "person" | null }>;
  createdAt: string;
  updatedAt: string;
};

export type ProductionJobListResponse = {
  jobs: ProductionJob[];
};

export type QaDefectStage = "setup" | "lesson" | "video" | "harness";

export type QaDefectCategory =
  | "qa_missed"
  | "false_alarm"
  | "wrong_fix"
  | "harness_bug"
  | "kyron_output"
  | "source_problem"
  | "cost_or_performance";

export type QaDefect = {
  id: string;
  workspaceId: string | null;
  runId: string | null;
  findingId: string | null;
  stage: QaDefectStage;
  category: QaDefectCategory;
  severity: QaSeverity;
  status: "open" | "triaged" | "resolved";
  origin: "reviewer" | "rejected_finding" | "audit";
  title: string;
  expected: string;
  actual: string;
  evidence: string;
  rootCause: string;
  createdBy: string;
  createdAt: string;
};

export type QaDefectListResponse = {
  defects: QaDefect[];
};

export type CreateQaDefectRequest = Pick<
  QaDefect,
  "stage" | "category" | "severity" | "title" | "expected" | "actual" | "evidence"
> & {
  workspaceId: string | null;
  runId: string | null;
};

export type LogLevel = "debug" | "info" | "warn" | "error";

export type LogCategory =
  | "auth"
  | "openai"
  | "kyron_api"
  | "kyron_mcp"
  | "qa"
  | "draft"
  | "system";

export type LogEventItem = {
  id: string;
  occurredAt: string;
  level: LogLevel;
  category: LogCategory;
  event: string;
  message: string;
  actorId: string | null;
  actorRole: string | null;
  qaRunId: string | null;
  workspaceId: string | null;
  kyronDraftId: number | null;
  durationMs: number | null;
  data: Record<string, unknown>;
};

export type LlmUsageItem = {
  id: string;
  occurredAt: string;
  purpose: string;
  provider: string;
  model: string;
  status: "completed" | "incomplete" | "error";
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  estimatedCostUsd: number | null;
  latencyMs: number | null;
  errorCode: string | null;
  actorId: string | null;
  qaRunId: string | null;
  workspaceId: string | null;
};

export type LogEventListResponse = {
  events: LogEventItem[];
  pagination: PaginationMeta;
};

export type LlmUsageListResponse = {
  usage: LlmUsageItem[];
  pagination: PaginationMeta;
};

export type UsageTotals = {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  costUsd: number;
  unpricedCalls: number;
  failedCalls: number;
};

export type LogSummaryResponse = {
  windows: Array<{
    label: string;
    hours: number;
    usage: UsageTotals;
    errorEvents: number;
  }>;
  byModel: Array<UsageTotals & { model: string }>;
  byPurpose: Array<UsageTotals & { purpose: string }>;
  generatedAt: string;
};

export type ModelPriceItem = {
  id: string;
  provider: string;
  model: string;
  inputUsdPerMillion: number;
  cachedInputUsdPerMillion: number;
  outputUsdPerMillion: number;
  effectiveFrom: string;
  note: string;
};

export type ModelPriceListResponse = {
  prices: ModelPriceItem[];
};

export type CreateModelPriceRequest = {
  model: string;
  inputUsdPerMillion: number;
  cachedInputUsdPerMillion: number;
  outputUsdPerMillion: number;
  note: string;
};

export type PurgeLogsRequest = {
  olderThanDays: number;
  confirm: true;
};

export type PurgeLogsResponse = {
  deletedEvents: number;
  deletedUsage: number;
};
