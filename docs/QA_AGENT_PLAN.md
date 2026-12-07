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
  any `generate_*` flag (refused by the writer), avatar changes, publishing.
- **Video format** (CPE or Stevens, chosen per draft): before QA reads a
  generated course, the app uploads the format's pages and sets the lesson's
  `custom_background` theme with the template page as the background of every
  scene (`image_signed_id`; Kyron's own logo off), then adds an opening page
  at the start of the Introduction (or the first lecture, when the course has
  none) and a closing page at the end of the Conclusion (or the last lecture).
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
- **Protected**: answer keys and lesson settings (`lesson.title`, `audience`,
  `objective`) are marked as high-impact on each change and applied
  automatically like other fixes (since Nov 4, 2026).
- **Switches**: `QA_KYRON_WRITES` and `QA_KYRON_VIDEO`, each `off`,
  `test-only` (drafts named "[QA Test] …") or `all`. Both default to `all` when
  unset or empty (since Nov 13, 2026; before, `test-only` and `off`). An
  explicit value wins over the default, so `QA_KYRON_VIDEO=off` is the kill
  switch; any other value counts as off. Rendering also needs writes, uses
  Kyron credits and starts only after a person approves the content and
  scenes. Without write permission or outside the switch, fixes are saved as
  proposed versions.

## Independent verifier

After the revision agent writes changes, `server/qa/verifier.ts` reviews each
one in a fresh call with different instructions and high reasoning effort
(purpose `qa.verify`): resolves, partial, does not resolve, or introduces an
error. A change that introduces an error is written back to its previous value,
saved as a version by "QA verifier", and its findings go back to the revision
agent with the verifier's reason. A finding still failing after two attempts
escalates (on a generated Kyron course: recorded as not fixed by QA).

## Video and narration loop

When QA has finished its own checks and fixes on a generated Kyron lesson, the
run waits in **Awaiting approval** (`QaRun.renderApproval`): the workspace owner
opens `/drafts/[id]/review` (step 4, "Check content & scenes"), checks the
course content and approves it (`POST /api/qa/runs/[id]/approve-render`). That
approval is the only decision a person makes on a generated course. The page
shows the course content only, as QA left it after its fixes:

- **Course:** the lesson fields.
- **Presentation:** Kyron's settings and the video format (the CPE or Stevens
  background, opening and closing pages, as found in the course).
- **Assets by topic:** each topic's objectives, enduring understandings and
  essential questions, then each asset: its scenes by video part (setup,
  on-screen text, narration, and its picture, which loads as it scrolls into
  view), or its script;
  questions with their options, correct answers and explanation or model
  answer; model answers, question bank, knowledge and misconceptions.
- **Vocabulary** and **lesson misconceptions**.

The approval card says what approving does: with rendering on it renders the
videos (Kyron credits); with rendering off it records the approval and renders
nothing. QA's findings and fixes are not on this page: they are on the QA
record (below), linked from it.

The content comes from a review copy QA stores on its snapshot (`review`),
built from the same Kyron read as QA's own checked content and without links.
`GET /api/qa/runs/[id]/course-review` serves it once per approval snapshot,
outside the polled run data. A check made before the review copy existed reads
the draft once and keeps the copy only while QA's content hash still matches.
A scene's picture loads on its own as it scrolls into view (in a fixed 16:9
box, so the page does not move). The server serves only a scene that is in
that run's review copy, reads its activity from Kyron (read-only), and streams
the picture through `GET /api/qa/runs/[id]/scene-picture` (https only; PNG,
JPEG, WebP or GIF; at most 10 MB; 20 s). An activity's picture links are kept
in server memory for 60 s, so its scenes' pictures cost one Kyron read; a kept
link Kyron refuses (it may have expired) is read once more. The signed link
never reaches the browser, the database or the logs. The CPE/Stevens
background is the app's own file (`GET /api/qa/runs/[id]/format-background`)
and loads on its own too.

The approval is refused if the lesson changed in Kyron since QA checked it,
in QA's checked content (`contentHash`) or in the review copy (`reviewHash`,
which leaves out what Kyron changes on its own: render status, pictures, the
unpublished flag); QA then checks it again. Only then does the run ask Kyron to render the lesson,
check the render status every 30 s, and compare Kyron's captions with the
approved script. The render is still running while `validate_lesson` lists a
missing video for an activity that has not failed; it failed when a narrated
video part (or its activity) reports `"error"`, and the failure names those
videos plus Kyron's own reason when its draft status gives one. A finished
result counts only once the render was seen in progress (or after 10 checks),
because right after the request Kyron can still show the previous render. A
video already in error before the request (read just before it, saved with
the request marker) counts as failed again only after it was seen rendering.
Once everything else is over, a new failure is reported at once (with that
video); otherwise the run waits on the old error for 5 minutes after other
videos were seen rendering, or 20 minutes if none were, then reports that
Kyron still shows an error for it. A check that fails is tried again 30 s
later: up to 6 times for a Kyron timeout or busy server (including its sign-in
service), once for anything else, then the run says the video check could not
finish. An error before the render request is sent (reading the run or the
budget) is retried and never counted as a render; a refusal before Kyron took
the request (not connected, rendering off) stops the run and clears the
request marker. Since Dec 7, 2026:
- **Marking.** A Kyron check that stops because the Kyron sign-in is missing or
  no longer works, before anyone approved it, is marked
  `stopCause: "kyron_sign_in"`. Checks stopped earlier are recognised by the
  message "Kyron is not connected. Use Connect Kyron first." Approved or
  rendering checks are not marked: a fresh check would drop the approval or a
  paid render, so the person chooses **Run QA again**.
- **Starting again.** A marked check starts again by itself, like Run QA again,
  when all of these hold:
  - Kyron was connected after the check began;
  - it stopped less than 7 days ago;
  - it is still its course's latest check.
- **When.** The first pass runs right after **Connect Kyron**: up to 20 checks,
  none started after 3 minutes. Each worker tick then starts one more. A pass
  claims a check before starting it (`restartClaimedAt`, checked against the
  run's version), so two passes never start one course twice. A check that
  began after the last connect does not count, so a sign-in that fails starts
  each course again at most once, never in a loop.
- **What it costs.** Nothing renders without a new approval.
- **What people see.** The stop message keeps only the cause; the next step
  (`kyronRestart`: on connect, starting, replaced, or run again) is worked out
  from the current state and added on the check page, the QA record and the
  plan page. Approved checks read "… The admin connects Kyron on the Kyron
  page." Owners are never told "Use Connect Kyron first", which only the admin
  can do. A missing connection (`kyron_not_connected`) is no longer reported
  as a missing write permission (`kyron_access`). Approving is off while the
  missing connection is the named cause; a site switch that is off is named
  instead.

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
