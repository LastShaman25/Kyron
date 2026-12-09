# Kyron Course QA Agent

Status as of November 13, 2026. Source proposal:
`Kyron_QA_Agent_Implementation_Plan.docx` (October 20, 2026).

## Goal

Fully automate course video generation. Quality checks run **inside the
generation runtime**, not as a separate tool: every course setup is checked and
fixed before Kyron builds it, and every generated lesson is checked once Kyron
finishes. On a generated Kyron course a person makes one decision: approving
its content and scenes before the videos render. QA's results, including what
it could not fix, are on the QA record. People still decide course-setup
escalations and handle a small random audit.

**Pilot scope:** Stevens CPE courses created by this launcher (rubric domain
`cpe`). A second rubric pack for high-school AI lessons (`hs-ai`) exists for the
M1/M2 material.

## How QA runs in the generation runtime

```text
Production job created (one per course) ── advanced by the scheduler (worker tick)
Generate course setup ──► setup check (inline) ──► revision agent: safe fixes written to the workspace
                                                   └► critical/unfixable → proposed version, escalated
Create course draft ──► submit gate: setup check current and passing? ──► Kyron draft (public API)
Server-side poller ──► Kyron reports "done" ──► generated-lesson check starts automatically
Lesson check ──► read through Kyron MCP (scenes, conversations, vocabulary, plus a review copy of the course)
             ──► checks ──► revision agent writes fixes scene by scene (lock version, read back), minor ones too
             ──► independent verifier: a fix that adds an error is reverted; QA retries or records it as not fixed
             ──► re-check ──► awaiting approval: the owner checks the course content and scenes (step 4)
             ──► approved ──► render video in Kyron (on by default; QA_KYRON_VIDEO) ──► narration check from captions
             ──► mismatch: fix narration and re-render once ──► QA record: what QA could not fix; publish (manual)
```

Every state of the content along the way (as read, as revised, as proposed) is
recorded as a numbered **content version**; see below.

- **After generation.** `generateCurrentUserWorkspaceCourseSetup` and batch
  generation run the setup check in the same request (up to 120 s; 60 s per
  batch workspace). The editor receives the already-fixed setup.
- **Before Kyron.** `submitCurrentUserDraftWorkspace` calls
  `assertSetupReadyForSubmission`. A stale or missing check re-runs inline.
  Changes proposed, escalated, blocked or failed checks stop submission unless
  the user chooses **Submit anyway**, which is recorded on the run and in the
  logs.
- **After Kyron.** The worker's server-side poller (every generating draft,
  every owner, at most every 30 s) starts the lesson check when a draft becomes
  `done`; a page that polls does the same.
- **Scheduler.** `npm run qa:worker` calls `/api/qa/driver` (later Vercel
  Cron). Each tick polls generating drafts, advances QA runs and updates every
  production job. Runs waiting on a render keep a timed lease so the worker
  does not spin.

### What the setup check covers

| Criterion | Checks |
|---|---|
| Setup matches the source | Description and objective describe what the sources teach, nothing invented. |
| Objective is measurable | One specific objective with an observable verb, achievable in the duration. |
| Audience is grounded | Matches the source; no invented employer, credential or prerequisite. |
| Duration and type fit | Duration fits the material; lesson/practice/scenario fits the content. |
| Title is clear | Specific and accurate. |

References are the workspace's own inputs: the pasted source text plus the
extracted text of every linked Source Library file. Proposed values are
validated (lengths, allowed durations and types) before they are written.

## Revision agent

`server/qa/revision-agent.ts`. One `revise` step per round replaces the earlier
one-fix-per-finding repair:

1. All open blocking findings (on a generated Kyron course, in the first round,
   also its minor findings; see below) go to the revision model (`OPENAI_REVISION_MODEL`,
   default `gpt-6-luna`, medium effort, strict JSON, `store: false`) together
   with the content, the source references, the checker's suggested values as
   hints, and the list of fields it may edit. One call returns one coherent set
   of field changes, so related fields stay consistent.
2. The server validates every change: only fields a finding names (for lessons
   also the other text fields of the same activity; answer keys only when a
   finding is about the answer key), existing activities, one change per field,
   allowed setup values and lengths, answer keys naming existing options.
3. Each change is decided with the policy (`decideRepair`): every proposed
   change is applied automatically where the content can be written, critical
   findings, answer keys and lesson settings included (since Nov 4, 2026). Only
   `propose_only` holds changes back. A change a person accepted from a
   course-setup escalation is applied exactly as approved (a lesson finding
   cannot be accepted; an admin can still reject or waive it).
4. Applied changes are written with a read before and after each field; a
   concurrent edit stops the round and escalates. The content is then re-read,
   saved as a new version, checked by the independent verifier, and the
   affected checks re-run. A change the verifier rejects is undone and the
   finding goes back to the revision agent with the verifier's reason. At most
   two rounds per finding; a finding still failing after that escalates. On a
   generated Kyron course an escalated finding is shown as **Not fixed by QA**
   on the QA record and nobody is asked to decide it (still stored as
   `escalated`).
5. Changes that cannot be applied (pasted content, or ones needing approval) are
   saved as a **proposed** version, downloadable in the paste format.

**Generated Kyron courses (since Nov 13, 2026).** Nothing waits on a person
except the approval of the content and scenes:

- QA fixes a minor finding itself only when all of these hold: QA can write to
  the course; there is no approval yet; it is the first revision round; the
  finding names an activity text field; it is not about length, video
  narration, a human check or scene setup (`structure.scene-setup`); it has had
  no attempt yet; at most 10 per run; and the run has used under half its token
  budget. These limits stop endless fix-and-recheck loops and a run that blocks
  on its budget with nothing to approve.
- A minor QA does not fix stays open with a note saying why, and is never
  escalated. A minor QA changed once is not changed again.
- After 4 revision rounds the remaining blocking findings (other than
  narration) stop being retried and are recorded as not fixed by QA.
- Course setups and pasted lessons keep the earlier behaviour. Minor setup
  suggestions keep the **Apply** button, because the setup is the person's own
  plan while they edit it.

Model calls are logged under purpose `qa.revision` with tokens and cost.

## Content versions

Table `qa_content_versions`, numbered per lesson and target (course setup or
generated lesson). Each version stores its status (`applied`: the content is in
this state; `proposed`: a revision not applied), author, model, QA run, source
(`workspace_setup`, `kyron_mcp`, `manual`), a hash of the lesson and activities,
a summary, the full content, and each changed field with before, after, reason
and the findings it resolves.

| When | Version | Author |
|---|---|---|
| A run reads content that differs from the latest version | applied | Workspace course setup, Edited in the workspace, Kyron generation, Changed in Kyron outside the QA agent, or Pasted by &lt;user&gt; |
| The revision agent writes and reads back changes | applied | QA revision agent (with model) |
| The revision agent's changes cannot be applied | proposed | QA revision agent (with model) |

Each version also writes a `qa.content.version` log event. Versions appear on
each run page, under **Logs → Content versions** (with CSV/JSON export), and
`GET /api/qa/content-versions/{id}?download=1` returns a version in the paste
format. Log purge does not delete versions.

### What the generated-lesson check covers

Structural rules, source fidelity (claims vs. workspace references), assessment
(questions solved with the key hidden), objective coverage and audience fit,
cross-field consistency, length against the chosen level, and — once a video
is available — narration vs. transcript. On pasted lessons, tutor behavior and
visuals are recorded as human checks. Generated Kyron courses get none (since
Nov 13, 2026): the owner's approval of the content and scenes takes the visuals
check's place. The rubric is unchanged.

The structural rule "No placeholder or nonsense text" (since Nov 11, 2026)
treats test or nonsense text as a major finding, so QA rewrites it like any
other fix. It catches template text (TODO, lorem ipsum, [insert …], {{…}}),
stock test strings ("test", "asdf", "sample text"), spoken narration with no
words, and fields where at least half the words are letter runs ("abcdef",
"cdefgab"), keyboard runs ("asdf", "qwerty") or one letter repeated ("aaaa").
Quoted text and capitalised labels such as ABCD are left alone. Kyron lessons
are checked scene by scene, so the finding names the scene. The audience-fit
review also rates nonsense the rule cannot catch (made-up words, off-topic
filler) as major.

### Length targets (since Nov 11, 2026)

Planning picks one length level per module; QA checks each asset against it
(`lib/length-targets.ts`, the length check in `server/qa/evaluators/length.ts`):

| Content | Brief | Normal | Detailed |
|---|---|---|---|
| Video (one per topic) | 1 min | 5 min | 15 min |
| Activity | 3 min | 8 min | 20 min |
| Practice / quiz | 5 min | 10 min | 30 min |

The level is stored as the Kyron lesson length it maps to: Brief 480 s, Normal
900 s, Detailed 1800 s (3600 s also reads as Detailed). The mapping is
calibrated on a generated draft: a 900-second Kyron lesson produced a
4.9-minute topic video, which is Normal. A topic is a Kyron section; its video
is its introduction, lectures and conclusion played back to back, and its
practice activities form its quiz. Before rendering, lengths are estimated from
narration at 150 words per minute, plus 2 minutes per learner turn for a
conversation (one turn per question-bank item, 3 when Kyron gives none) and
1 minute per multiple-choice question. A length closer to another level's
target than to the chosen one is a minor finding with a "needs review" check,
listed on the QA record with each topic's video length; QA never changes
lengths and they never block. Setup QA
likewise reports on the chosen level but never changes it.

## Production jobs

Table `production_jobs`, one per course, created when the course setup is first
checked (single drafts and batches alike). Each scheduler tick recomputes the
stage from the durable records and logs every change (`production.stage`):

| Stage | Meaning |
|---|---|
| Course setup | Setup generated, checked and fixed; waiting for the Kyron draft |
| Kyron generating | The draft exists; Kyron is generating |
| Lesson QA | Reading, checking, revising and verifying the lesson |
| Awaiting approval | QA is done; the owner checks the course content and scenes (step 4) and approves them to render video |
| Video | Rendering in Kyron and checking the narration |
| Needs review | What a person must do is listed (video; for course setups and pasted lessons also escalations and human checks) |
| Ready | Script and video checks passed (and human checks, on pasted lessons); publishing stays manual |
| Blocked | Kyron failed, configuration missing, or the course budget is spent |

Kyron's draft status also turns "error" (or "started") during later video
renders. Once QA has checked the course from Kyron, the course counts as
generated (Kyron's message is kept as "Course built. Kyron reports: …"),
and a failed render QA requested shows on the lesson run ("The render failed;
run QA again and approve a new render"), not as a failed generation.

`QA_COURSE_BUDGET_USD` (default $1) caps model spend per course: once reached,
model steps stop and the job shows **Blocked**. The **QA agent → Production**
tab lists every job with its stage, what is needed, links and cost.

## Kyron MCP read and write

Connected with permission `read write` (client file served as JSON, see the
README). The app is the only caller; models never get tools.

- **Read** (`server/qa/kyron-lesson.ts`): collection → draft lesson → sections →
  activities → scenes, plus vocabulary. Lecture narration and on-screen text
  are the joined scene text for the checks; each scene's narration, title and
  on-screen text is its own field (`scenes.<id>.narration`, …). Conversations
  map to open questions (question and model answer) with their misconceptions
  as tutor guidance. Vocabulary is checked as a "Vocabulary" activity.
- **Write**: only `update_lesson_activity`, `update_lesson`,
  `update_lesson_section`, `update_vocabulary_item`, `create_direct_upload` and
  (for video, after the person's approval, as the last step)
  `regenerate_all_lesson_videos`. Every edit carries the lesson's
  `lock_version`; a refusal becomes a conflict and escalates. Scene narration
  keeps the lecture script in step. Never sent: scene or vocabulary deletion,
  avatar changes, publishing, and any `generate_*` flag (refused by the
  writer), with one exception since Dec 7, 2026: `generate_scene_image` on
  exactly one scene, to redraw a picture the picture check found stray text
  in (`isScenePictureRedraw`; nothing else may ride along).
- **Video format** (CPE or Stevens, chosen per draft): before QA reads a
  generated course, the app checks and repairs the lesson's template settings
  (`templateSettingNeeds`), sending only what is missing:
  - the `custom_background` theme with the template page as the background of
    every scene (`image_signed_id`), when Kyron has none. The page carries the
    template's logo;
  - Kyron's doodle background texture off (`should_scenes_show_bg_texture:
    false`): Kyron's own title cards ("doodle scenes") drew it instead of the
    template;
  - the template's logo (`assets/video-formats/<format>/logo.png`) as the
    lesson's own logo (`logo_image_signed_id`) instead of the organization's.
    Kyron's logo setting stays off (`should_scenes_show_logo: false`), since
    the pages carry the logo and Kyron has no per-scene switch; Kyron still
    draws the lesson's logo in the corner of its own title cards, which now
    shows the template's logo. A person's later choices (the logo switched on,
    a logo of their own) are left alone.

  Content scenes in "Full Image" (`image_full`) move to "Image Left" (picture
  shown whole, a hidden presenter back): their picture filled the frame and
  hid the template. The app then adds an opening page
  at the start of the Introduction (or the first lecture, when the course has
  none) and a closing page at the end of the Conclusion (or the last lecture).
  Settings and scene moves happen only before any render, and not at render
  time. "Check content & scenes" lists Kyron's own values (background picture
  set, doodle texture, whose logo).
  The pages are `image_full` scenes with the avatar hidden: the
  custom-background theme draws only `text_left`, `text_center`,
  `text_bottom`, `image_left` and `image_full`, and a scene in any other
  layout (the pages were `full_bleed_image` until Dec 7, 2026) makes Kyron
  fail the whole activity's video. Every check repairs pages already there to
  that setup and adds missing ones; the background is not changed once videos
  were rendered (that re-renders every video). Just before a render, QA
  repairs the pages again (adding nothing) and sends no render while any
  scene is in a layout the theme cannot draw. QA's content checks skip the
  two pages, but "Scenes are set up correctly" checks them and every scene's
  layout against the theme's layouts, read from Kyron with the course
  (`list_scene_layout_previews`, names only).
- **Scene pictures** (rubric v5, "Scene pictures have no stray text", since
  Dec 7, 2026, after Kyron drew its color palette with hex codes into a
  picture): after the text checks, a `pictures` step has the QA model look at
  every scene picture except the template's pages, three a step, at once
  (`scene-pictures.ts`). A picture with stray text (color codes or palettes,
  prompt text, file names, watermarks, interface elements, garbled words) is
  saved as due for a redraw; the next step asks Kyron to redraw it
  (`generate_scene_image`), one redraw after another, so an interrupted step
  never asks twice. QA looks for the new picture (a different file, by
  SHA-256) every usual wait for Kyron, for 10 minutes at most, and checks it
  again. No redraw when QA may not write to the course, or once its videos
  were rendered. A picture that still shows stray text, or was not redrawn,
  becomes a major finding that goes straight to a person ("Redraw or replace
  the picture in Kyron Studio"); the course still goes on to the approval. A
  lost Kyron sign-in stops the run as in every Kyron step; a step that keeps
  failing ends the check with the open pictures not tested, and QA goes on.
  A pasted lesson is not held to the rule; a course with no pictures passes
  it. Kyron's template settings on "Check content & scenes" are left out of
  the approved course's fingerprint.

While `validate_lesson` is clear, a full check reads every
activity in full on the first check and after three light checks in a row
(about every 2 minutes). A light check reads in full only activities whose list
status is neither "ok" nor empty, videos still showing an old error, and videos
the last check saw rendering: on Nov 12, 2026 the re-render cost 11 Kyron calls
per check, and a light check costs 5. Before a light check's "done" or
"failed" counts, it reads the activities it skipped and decides again. A video
that shows rendering or failing only on its own part, while its activity's
list status says "ok" or has none, is found at the next full check. A render
that brief (under 2 minutes) can go unseen, so it does not restart the
old-error wait. While a render check waits, an open page asks for the run when
the check is due (`nextStepInMs`) instead of every 1.5 s.
A failed render is never retried on its own: the review page offers
**Run QA again**, which needs a new approval. Since Nov 11, 2026 (the first
live render missed a failed Introduction video). If they differ, the agent may adjust the
scene narration and the lesson is rendered once more; a second mismatch is
recorded as not fixed by QA. One approval covers at most two renders; "Run again" starts a new
run that needs a new approval. Only the workspace owner or the admin can
approve, only the latest check of the lesson, and only while no video is
attached. A failed render request is never retried, and a request interrupted
after Kyron accepted it is not sent again, so one failure cannot pay for two
renders. Approval is refused while the run's token budget or the course budget
is spent, because the video could not be checked afterwards. Rendering is on
by default since Nov 13, 2026. With rendering off (`QA_KYRON_VIDEO=off`, or
writes off) the approval is recorded and nothing is rendered. Such a course
never renders by itself once rendering is turned on: the page then offers
**Render now (uses Kyron credits)**, which checks the course against Kyron
like any approval, records a fresh approval and renders. A fix applied after a render makes the narration check stale, so the
run cannot reach Verified until the video is checked again.

### Rendered videos on the course page (since Dec 7, 2026)

- **How a render ended** is kept on the run (`renderOutcome`): `done`,
  `failed` (with the activities Kyron named), `unfinished` (it did not finish
  within the checks, or its status could not be read) or `not_sent` (the
  request failed). It is cleared when a render or re-render is requested. Runs
  from before it count as rendered when their narration check did not fail.
- **Step 5 shows the videos** once a render is over (`lib/rendered-videos.ts`
  `finishedRender`): grouped by topic in course order, each with Kyron's state
  (Rendered, Kyron could not render this video, Still rendering, Not
  rendered), its length and captions. The page title becomes "Videos: …", the
  approved content folds into "Content you approved" below, and links to an
  asset (`#asset-…`) unfold it. While a re-render runs the videos are hidden:
  they still carry the old narration. Not shown when the request failed.
  The step bar says "Videos ready" only once QA is done with them.
- **Playing:** Kyron's videos are MP4 files on Google Cloud Storage with
  signed links that last an hour from each read (checked read-only on draft
  14949). The links never leave the server. One route (one Vercel function,
  so a warm instance plays from the list's reads) serves
  `/api/qa/runs/[id]/rendered-videos`: the list of narrated videos (no links;
  one `review.video` read per activity, kept a minute), `…/video` (at most
  8 MB per range request: 206, HEAD, 416; the whole file for a download
  without a Range header; https only; MP4 checked) and `…/captions` (WebVTT).
  Video and caption addresses carry the render number, so a re-render's
  videos never play as the earlier ones. A kept read serves playback for 20
  minutes, and a list refresh replaces it only once the new read succeeded;
  Kyron is read again for something a kept read lacks at most once a minute
  per activity. Each player loads once it scrolls near (its own download
  button is hidden: one long request could be cut off for a long video;
  "Download all videos" downloads in short pieces); while a video still
  renders, the list is read again after 1, 2,
  then every 5 minutes, never in a hidden tab. A warning shows when QA changed
  the course after the shown render and no render followed (the render keeps
  the course copy it was made from). Only the course owner,
  team reviewers or the admin can play them, and only videos of the course
  they approved.
- **Where they live:** only in Kyron's storage. Course Studio keeps no copy
  (no Blob, no database rows); it streams them on request.
- **Download all videos** (since Dec 9, 2026;
  `features/template-review/video-download.ts`): one ZIP of the rendered
  videos, built in the browser and saved once every video is in. Each video
  comes through `…/video` in Range pieces of at most 8 MB (so no request
  runs near the function's time limit), one video at a time (so Kyron is
  read no faster than when the page plays them); a piece that fails is tried
  twice more. The ZIP (stored, no compression; UTF-8 names) has one folder
  per topic (`1. Topic`), numbered files in course order
  (`01 Video - Name.mp4`, a long name cut but never the part label) and each
  video's captions beside it (`….en.vtt`). Names are kept valid and short
  for Windows and macOS. Videos that are not rendered are left out and
  counted next to the button; captions that cannot be downloaded are left
  out and named. Progress, a ticking clock and Cancel show while it runs;
  the page asks before it is closed or reloaded and before one of the app's
  own links leaves it; nothing is saved when it stops (also when QA hides
  the videos for a re-render). The app's own "retryable: false" errors are
  not tried again. The whole
  ZIP is held in the browser's memory until saved (fine up to several
  hundred MB; Kyron's videos are about 8 MB per minute).

## QA record

QA's results live on the QA record (`/qa/runs/[id]`), not on the approval page.
For a lesson run it shows:

- **Course report:** each topic's video length and its category, and each
  asset with its type (asset names link to the asset on Check content &
  scenes); what QA fixed (before and after); what was resolved on re-check;
  what QA noted and why it did not change it; and what QA could not fix.
  Activity and practice lengths are checked but not shown.
- **Render panel** (generated Kyron courses): whether rendering is on, the
  video format result (with **Run QA again to apply it** when it failed), the
  approval (requested, who and when, renders used of allowed), the render
  status with Kyron's or QA's message, and **Copy report for Kyron support**.
  Nothing on it starts a render.
- **References:** the workspace sources QA checked against, with their text
  collapsed.
- The human checks panel only on runs that have human checks.

No Kyron links are shown.

## Defect library

Table `qa_defects`; **QA agent → Defects**. Reviewers log what QA missed, false
alarms, wrong fixes, harness bugs, Kyron output errors and source problems.
Findings a reviewer rejects and audits that find a defect are added
automatically. CSV/JSON export feeds the testing sets.

## Key facts

- **The public Kyron API has no lesson content.** Reading and editing generated
  lessons requires Kyron MCP.
- **Kyron MCP** (`https://www.kyronlearning.com/mcp`): OAuth 2.1 with PKCE and
  refresh tokens, no service account, apps identified by a public client
  metadata file (CIMD), scopes `read`/`write`/`claudeai`. Its tool list is
  visible only after sign-in.

## Decisions

| # | Decision | Reason |
|---|---|---|
| 1 | TypeScript inside this Next.js app. | Project stack; reuses Neon, OpenAI, source extraction and polling. |
| 2 | QA runs inline in generation and submission, with a time budget; leftovers continue in the worker or an open page. | QA is part of the runtime and cannot depend on an open browser. |
| 3 | Our server is the only Kyron MCP caller. Models never receive tools; repairs are structured patches the server validates. | Untrusted content must not steer writes. |
| 4 | Every write is re-read before and after; a concurrent edit escalates. | Never overwrite a person's change. |
| 5 | `QA_AUTONOMY_POLICY=auto`: every proposed fix applies automatically, critical findings and answer keys included; each is read back, verified independently and re-checked; at most two attempts. Writes stay limited by `QA_KYRON_WRITES`. | QA runs without a person in the loop (decided Nov 4, 2026); a person sees only findings that two attempts could not fix. On a generated Kyron course these are listed as "Not fixed by QA" on the QA record, and nobody decides them (Nov 13, 2026). |
| 5a | One revision agent (`gpt-6-luna`) resolves all open findings per round; the server validates and applies its changes. | Related changes stay consistent, and corrections use a pinned model. |
| 5b | Every content state is saved as a numbered version with before/after per field. | A full audit trail of what the agents changed and why. |
| 6 | Missing evidence is NOT_TESTED, never PASS; a run with untested required checks ends **Incomplete**. | A green summary must not hide gaps. |
| 7 | Video generation starts only after QA finishes and the owner approves the content and scenes; at most one re-render per approval; a failed render request is not retried; publishing is not built. | Cost control; the user checks the content and scenes before credits are spent (Nov 11, 2026); `AGENTS.md`. |
| 7a | One durable production job per course, advanced by one scheduler; a server-side poller replaces the open-page dependency. | Courses move without anyone watching a page. |
| 7b | An independent verifier reviews every applied fix and can undo it. | The agent that wrote a fix does not grade it. |
| 7c | Kyron writes are controlled by `QA_KYRON_WRITES`: "[QA Test]" drafts only while the harness was validated; `all` since Nov 9, 2026. Since Nov 13, 2026 `all` is also the code default for `QA_KYRON_WRITES` and `QA_KYRON_VIDEO`; an explicit `off` or `test-only` still wins. | Safe testing first, then QA fixes every draft; renders still wait for the owner's approval of the content and scenes. |
| 7d | On a generated Kyron course, approving the content and scenes (step 4) is the only human step. QA fixes minor findings itself within strict limits, creates no human checks, and lists what it could not fix on the QA record; QA's results are on the QA record only. | Decided Nov 13, 2026: one clear decision for the person, everything else automated. Course setups keep their **Apply** button and escalations. |
| 8 | OpenAI `gpt-6-luna`, medium effort (high for the verifier), strict JSON, `store: false`, token budget per run. With `AI_GATEWAY_API_KEY` the same calls go through Vercel AI Gateway as `openai/gpt-6-luna`, pinned to OpenAI; transcription stays on `OPENAI_API_KEY`. | Configured and tested; one key for deployment on Vercel. |
| 9 | Admins and developers see QA across the team; other users see their own. | Review needs one shared queue. |

## Storage (Neon)

Migrations `100`–`125` (one statement per file, numbered from 100 so they cannot
collide with other branches):

- `qa_lessons`, `qa_snapshots`, `qa_runs`, `qa_rubric_approvals` — documents in
  JSONB with indexed columns. Runs use a version column for optimistic updates
  and lease columns for atomic claims.
- `qa_content_versions` — numbered content versions with field-level changes.
- `production_jobs` — one per course, with stage, needs, cost and events.
- `qa_defects` — the defect library.
- `app_log_events`, `llm_usage_events`, `model_pricing` — the log system, with
  `gpt-6-luna` and `gpt-4o-transcribe` prices seeded from OpenAI's pricing page.

Apply only these files with the one-off command in the README when the database
is shared: `npm run db:migrate` re-runs every migration, and `023` rewrites batch
rows each time. Uploaded videos for narration checks stay on local disk under
`.data/qa/media`.

## Log system

- **Writer:** `logEvent()` and `recordLlmUsage()` are best effort and scrub
  secrets (keys, tokens, cookies, codes, connection strings, signed-URL
  parameters). An `AsyncLocalStorage` context tags model calls made inside a QA
  step with that run and workspace.
- **Logged:** every OpenAI call (tokens, cached and reasoning tokens, latency,
  status, estimated cost at the price in effect), Kyron API requests, Kyron MCP
  connection and tool calls, sign-ins, QA steps, content versions, overrides,
  draft creation and unexpected errors.
- **Viewer (`/logs`, admin and developer):** totals for 24 hours / 7 / 30 days,
  breakdown by model and purpose, filterable events with details, model usage
  linked to QA runs, content versions with before/after, CSV/JSON export, and
  prices. The admin can add a price
  (effective immediately, never rewriting past costs) and purge old logs after
  confirmation.

## Roles

| Capability | admin | developer |
|---|---|---|
| Drafts, sources, batches, QA on own workspaces | ✓ | ✓ |
| QA overview across the team, logs, export | ✓ | ✓ |
| Kyron connection, rubric approval, finding decisions (escalations: course setups and pasted lessons), audits, human checks | ✓ | — |
| Model prices, log purge | ✓ | — |

## Status

| Area | Status |
|---|---|
| Access-code sign-in, roles, localhost guard | Done |
| Kyron MCP sign-in and tool explorer | Connected (read; write after reconnect) |
| Kyron lesson read, scene-level write, video render and captions | Done; writes and renders on for every draft by default (Nov 13, 2026); renders wait for the owner's approval |
| Check content & scenes (course content only, pictures through the app) and the QA record | Done (Nov 13, 2026); not yet checked live in the browser |
| QA in the generation runtime (setup check, submit gate, lesson check trigger) | Done |
| Generated-lesson checks, revision agent, independent verifier, narration loop | Done |
| Production jobs, scheduler and server-side poller | Done |
| Defect library | Done |
| Content-version log (`qa_content_versions`, Logs tab, run panel, download) | Done |
| Neon storage for QA | Done |
| Log system and `/logs` | Done |
| Rubric tuning | Waits for known defects from colleagues |

## Pasting a generated lesson (without Kyron MCP)

On the workspace page, **Quality checks → Generated lesson → Paste generated
lesson content**. The workspace sources are added as references automatically.

```json
{
  "lesson": {
    "title": "…",
    "audience": "…",
    "learningObjectives": ["…"],
    "durationSeconds": 900,
    "assetType": "lesson"
  },
  "activities": [
    {
      "id": "intro",
      "type": "instruction | question | conversation | scenario | reflection | other",
      "title": "…",
      "narration": "…",
      "onScreenText": "…",
      "question": {
        "prompt": "…",
        "options": [{ "id": "A", "text": "…" }],
        "answerKey": ["B"],
        "rationale": "…"
      },
      "tutorGuidance": "…"
    }
  ]
}
```

Only `lesson.title` and one activity are required; missing content is reported
as NOT_TESTED.

## Run outcomes

| Stage | Meaning |
|---|---|
| Awaiting approval | QA finished; the course content and scenes wait for the owner's check and approval (step 4) before any video is rendered. |
| Passed | Automated checks passed. For pasted lessons, video narration and human checks are still needed. A generated Kyron course stays here while its video is not checked, or when QA could not fix some findings ("QA could not fix N finding(s); see the QA record."). |
| Verified | Lesson script and video narration passed: on a generated Kyron course with nothing left unfixed, on a pasted lesson with its human checks passed too. |
| Changes proposed | Blocking findings remain, with proposed changes to apply in Kyron Studio (QA could not write to the content). |
| Needs decision | Escalated findings on course setups and pasted lessons wait for the admin. On a generated Kyron course the label reads "Not fixed by QA"; it no longer ends in this stage and never waits for a decision. |
| Incomplete | No blocking findings, but a required check could not run (for example, no sources). |
| Blocked | Cannot continue: waiting for Kyron MCP, missing configuration, or the token budget. |

## Configuration

`ACCESS_CODE_ADMIN`, `ACCESS_CODE_DEVELOPER`, `SESSION_SECRET`,
`DATABASE_URL`, `AI_GATEWAY_API_KEY` (optional), `OPENAI_API_KEY`, `OPENAI_MODEL`, `OPENAI_QA_MODEL` (optional),
`OPENAI_TRANSCRIPTION_MODEL`, `OPENAI_REVISION_MODEL`, `QA_AUTONOMY_POLICY`, `QA_RUN_TOKEN_BUDGET`,
`QA_AUDIT_RATE`, `QA_KYRON_WRITES`, `QA_KYRON_VIDEO`, `QA_COURSE_BUDGET_USD`,
`QA_VIDEO_POLL_MS` (tests), `CRON_SECRET`, `KYRON_MCP_URL`, `KYRON_OAUTH_CLIENT_ID`,
`APP_BASE_URL`, `TOKEN_ENCRYPTION_KEY`, `KYRON_MCP_READ_TOOLS`, `QA_DATA_DIR`
(media only).

## Verification

`npm run lint`, `npm run typecheck`, `npm test` and `npm run build`. The
pipeline tests run against an in-memory copy of the QA store and cover the
setup fix loop, the submit gate, escalation of critical setup problems, waiting
for Kyron MCP, pasted-lesson proposals, writable fixes, concurrent edits, the
token budget, the content versions each of these records, scene-level Kyron
fixes, verifier reverts, the render and re-render loop and the course budget.
The Kyron tests use a fixture read from draft 14826 and cover mapping, update
building, lock versions, conflicts and the write switches; production tests
cover every stage.
