# Kyron Public API Notes

## Connection

- Base URL: `https://app.kyronlearning.com/api/v2`
- Authentication: `Authorization: Bearer <KYRON_API_KEY>`
- Requests are scoped to the API key's organization.

The repository OpenAPI file is the source of truth for request and response
schemas: `docs/reference/openapi.yaml`.

## Used endpoints

- `GET /organizations/current`: authenticated organization name and ID
- `POST /lesson_collections`: create an asynchronous asset
- `GET /lesson_collections/{id}`: read generation status and URLs
- `POST /files`: request a signed file-upload target
- `GET /asset_folders`: list direct child folders
- `POST /asset_folders`: create a top-level folder or subfolder

The public API also documents list, publish, and delete operations. Publishing
and Kyron asset deletion are outside the V1 application.

## Folder support — document reviewed September 14, 2026

The launcher implements folder listing, nested browsing, folder creation, and
optional folder placement during course creation. It stores the selected folder
ID and a display-path snapshot on each workspace. A Batch can provide a default
destination, and an individual Batch workspace can override it before
submission.

| Endpoint | Documented behavior | Launcher status |
| --- | --- | --- |
| `GET /asset_folders` | List direct child folders, with optional `parent_id`, `page`, and `per_page`. Omitting `parent_id` lists top-level folders. | Implemented |
| `POST /asset_folders` | Create a folder with a required `name` and optional `parent_id`. The default parent is the organization's root folder. | Implemented |
| `GET /asset_folders/{id}` | Return the folder itself, its direct child folders, and its direct lesson collections. | Not used; the picker lists children through `GET /asset_folders` |
| `PATCH /asset_folders/{id}` | Rename a folder using `name` or move the folder using `parent_id`. | Deferred |
| `DELETE /asset_folders/{id}` | Delete an empty folder. The organization's library folder cannot be deleted. | Deferred |

`AssetFolder` contains `id`, `name`, `parent_id`, `created_at`, and `updated_at`.
The organization's root folder has a null `parent_id`. Folder names must be
unique among siblings; a duplicate name on creation returns `422`. Deleting
a nonempty folder or the library folder also returns `422`.

Folder detail returns `asset_folder`, `asset_folders`, `lesson_collections`, and
`meta`. Child folders and lesson collections share one pagination sequence,
even though they appear in separate arrays. The parent `asset_folder` stays
the same across pages. Listing children does not recursively list descendants.

### Creating a course in a folder

`POST /lesson_collections` now accepts optional integer `asset_folder_id`.
Omitting it creates the course at the top level of the organization's library,
which preserves the launcher's existing behavior. An inaccessible or missing
target folder returns `404`.

The five required fields remain `name`, `description`, `learning_objective`,
`audience`, and `duration`. Asset types, duration choices, attachment limits,
and the `LessonCollection` response fields are unchanged. The response schema
does not include `asset_folder_id`, so it does not confirm placement directly.

Kyron folders organize generated assets in Kyron Studio. They do not add folder
storage to the launcher's Source Library or change its Blob upload workflow.
The launcher does not provide a separate Kyron Library management page; folder
selection and creation stay inside the draft workflows.

### Publishing response update

`POST /lesson_collections/{id}/publish` now documents `409` when publishing is
already in progress. Publishing remains outside the implemented launcher flow.

## Draft lifecycle

Creation returns the full asset record immediately, including:

- `id`
- `status` and `status_message`
- `preview_url`
- `editor_url`

Observed statuses are `started`, `done`, and `error`. The preview and editor URLs
exist while generation is running, but the UI exposes them after completion.

The status also covers Kyron's later work on the draft. After a video render
in which one video failed (draft 14826, November 11, 2026), it turned from
`done` to `error` with "Could not start avatar video generation for scene
611410", while Kyron MCP's `get_lesson_collection` still reported `done`. Once
QA has checked a draft's course from Kyron, the launcher keeps the draft as
`done`, shows Kyron's message as "Course built. Kyron reports: …", and
reports renders QA requested on the QA run
(`server/drafts/kyron-drafts/generated-status.ts`).

Kyron remains the source of truth. A documented `404` can mean the asset was
deleted or the current API key cannot access it.

## File upload

1. Call `POST /files` with filename, byte size, Base64 MD5 checksum, and MIME
   type.
2. Receive `signed_id` plus `direct_upload.url` and required headers.
3. `PUT` the original PDF/PPTX bytes to the signed URL.
4. Pass `signed_id` as `alignment_content_signed_id` during creation.

Supported files are PDF and PPTX up to 250 MB.

Both browser-to-storage and server-to-server uploads were verified with a test
PDF. Normal browsers still block the direct `PUT` because the current storage
CORS policy does not allow the application origin. The application therefore
streams the selected private Blob through the server to Kyron's signed target.
The real workspace flow—selecting a Source Library file, transferring it, and
creating a draft with `alignment_content_signed_id`—has been manually verified.

The application's source ingestion may support additional formats such as
DOCX. That does not imply that Kyron accepts those files as attachments. A
DOCX can be parsed for AI course setup recommendations, but it must be converted
or omitted during Kyron submission unless Kyron confirms public DOCX support.

Private object storage holds the file bytes and Neon stores ownership, storage
references, processing state, extracted content, and a reusable MD5 checksum.
New uploads calculate and save the checksum when the file enters the Source
Library. Older records without a checksum retain a submission-time fallback
that calculates and caches it before the first attachment transfer. On
submission, the server reads a supported file as a stream, uploads it to
Kyron's signed target, and sends the returned `signed_id` with the draft
creation request.

Draft, Source Library, and Batch management endpoints are paginated. Draft
synchronization is bounded separately from the displayed page so active or
stale records are not skipped simply because they are not currently visible.

## Kyron MCP — reviewed October 30, 2026

Kyron's documented MCP server (`https://www.kyronlearning.com/mcp`) is the
supported route to lesson content beyond the public API. It is not one of the
undocumented `/api/v1` endpoints, so the launcher may use it.

- Authentication is OAuth 2.1 authorization code with PKCE (S256) and refresh
  tokens. There is no API-key or service-account grant, so a Kyron user signs
  in once and the app refreshes the tokens.
- Kyron registers clients through OAuth Client ID Metadata Documents (CIMD).
  The client ID is the HTTPS URL of a public JSON file; there is no dynamic
  registration endpoint. Public clients (`token_endpoint_auth_method: none`)
  are accepted.
- Scopes are `read`, `write`, and `claudeai`. The launcher requests `read`
  until automated repairs are approved.
- `resource_indicators_supported` is `false`, so authorization requests omit
  the `resource` parameter.
- The tool list is visible only after sign-in. Kyron's help article
  ("Connecting to Kyron: API vs. MCP") describes setup, not tools. The admin
  **Kyron connection** page lists them and can download a dated capability
  manifest.

### Connected and mapped — November 2, 2026

- Kyron accepted the client file only when served as `application/json`
  (GitHub raw gists are `text/plain` and were rejected as "unknown client").
- 103 tools, 39 read-only. The QA harness reads with `get_lesson_collection`,
  `get_lesson`, `list_lesson_sections`, `list_lesson_activities`,
  `get_lesson_activity`, `list_vocabulary_items`, `get_lesson_lock_version` and
  `validate_lesson`.
- It writes only with `update_lesson_activity` (scene `scene_narration`,
  `scene_title`, `scene_text` per video part; `content`; `question`; `answer`;
  `responses[].is_correct`), `update_lesson`, `update_lesson_section`,
  `update_vocabulary_item`, and renders with `regenerate_all_lesson_videos`.
  Every lesson edit sends `lesson_lock_version`; Kyron answers 409 when the
  lesson changed since it was read.
- Scene narration and on-screen text are stored as HTML (`<p>`, `<ul><li>`);
  edits keep that format. A lecture's `content` is its scenes' narration in
  order and is updated with the scene.
- With read permission, `get_lesson_segment` and
  `get_lesson_segment_transcript` return "Access forbidden"; scene caption
  files (`scene_captions_vtt_url`, signed links) carry the rendered narration.
- `validate_lesson` lists missing videos until rendering finishes ("Some
  videos are missing", "Some invisible avatar videos are missing", each with
  `activity_ids`). It does not list a video that failed but kept its old file.
- Each video part (`lecture_video`, `question_video`, `wait_video`, …) has a
  `video_status`: `null` when not rendered (every video before the first
  render, and conversations' wait videos always), `"ok"` when rendered,
  `"error"` when the render failed; the activity's `status` is then `"error"`
  too, also in `list_lesson_activities`.
- Kyron's `citations` field was empty for the generated draft.
- Each scene in `get_lesson_activity` carries a signed `scene_image_url` whose
  lifetime Kyron does not document. "Check content & scenes" keeps an
  activity's links in server memory for at most 60 s (never stored, logged or
  sent to the browser) and reads the activity again when a kept link is
  refused.

## API gaps for future workflow

The current public API document still does not provide operations to:

- read generated sections, activities, scripts, or transcripts
- perform detailed editor operations
- move an existing lesson collection to another folder; the folder `PATCH`
  operation moves folders only

Kyron Studio uses undocumented `/api/v1` endpoints for some of these features.
They must not be used by this application unless Kyron exposes and supports
them publicly.
