# Course Draft Workspace

Internal Next.js application for preparing, generating, and monitoring editable
course drafts.

## Current workflow

```text
1. Upload & prompt        – upload the source file (a PDF or PPTX also goes to Kyron) and write the generation prompt
2. Plan                   – AI drafts the outcome, audience, title, description, asset type and length
                            (Brief / Normal / Detailed); review and edit, then create the Kyron draft
3. Build & QA check       – Kyron builds the course; the CPE or Stevens template is applied; QA checks the
                            content and scene setup and applies its fixes automatically (minor ones too);
                            nothing waits on a person until step 4
4. Check content & scenes – /drafts/[id]/review shows the course content only: lesson, presentation (with the
                            video format), assets by topic with every scene, vocabulary and misconceptions;
                            approving it is the only decision a person makes and starts rendering (uses Kyron
                            credits); a built draft opens here directly, with every scene's picture
5. Render video           – Kyron renders; QA checks the narration

"Template" means only the CPE or Stevens pages (background, opening, closing); Kyron's output is "the course".
QA's results (fixes with before/after, what QA could not fix, topic video lengths, the video format result,
the approval and render status, references) are on the QA record, /qa/runs/[id].
```

Length targets per content type (minutes), checked by QA:

| Content | Brief | Normal | Detailed |
|---|---|---|---|
| Video (one per topic) | 1 | 5 | 15 |
| Activity | 3 | 8 | 20 |
| Practice / quiz | 5 | 10 | 30 |

Only workspace-created drafts appear in the management list. Kyron remains the
source of truth for generation status; the app's Postgres database (Supabase)
stores workspace data, ownership, and the last synchronized Kyron state.

The Source Library stores private PDF, PPTX, and DOCX files in Vercel Blob and
owner-scoped metadata in the database. Files can support AI analysis, and one PDF or
PPTX can be streamed from private storage to Kyron during draft submission.
Files linked to active workspaces cannot be deleted.

## Local setup

1. Copy `.env.example` to `.env.local` and add the required values. Generate
   `SESSION_SECRET` and `TOKEN_ENCRYPTION_KEY` with the commands shown in
   `.env.example`.
2. Link the project with `npx vercel link`.
3. Connect the Vercel Blob store to the project for Development (Vercel →
   Storage → the store → Connect Project), then run
   `npx vercel env pull .env.development.local --environment=development` so
   local server code can reach private Vercel Blob files through OIDC. It
   brings `BLOB_WEBHOOK_PUBLIC_KEY`, which every upload needs, and a
   short-lived `VERCEL_OIDC_TOKEN`; pull again when uploads say they aren't
   set up. Always name the file: a bare `vercel env pull` overwrites
   `.env.local`. For `npm run dev`, values in `.env.development.local` win
   over `.env.local`, so after each pull keep only the `BLOB_*` and `VERCEL_*`
   entries in it and delete anything else (such as `POSTGRES_URL`).
4. Run `npm install`.
5. Set `POSTGRES_URL` in `.env.local` to the Supabase project's Transaction
   pooler string (Supabase → Connect → Connection string, port 6543, with the
   database password filled in). Every Vercel deploy creates and updates the
   tables; for a database no deploy has reached yet, run `npm run db:migrate`
   once.
6. Run `npm run dev`.

### Sign-in and accounts

Everyone signs in with an access code; a signed cookie (`SESSION_SECRET`) keeps
the session for up to 12 hours. Each account has its own drafts, sources and
batches. There is no other sign-in (Clerk was removed).

- **Accounts** (`/accounts`, admin only): the admin adds an account for each
  person (name, optional email, role User, Developer or Admin; new accounts
  start as User). Its code is
  generated (`XXXX-XXXX-XXXX`) or typed (at least 8 letters or numbers, not one
  of the env codes). The code is shown once, with a ready-to-send invitation;
  only its hash is stored. Codes ignore case, spaces and dashes. To give a code
  again, use **New code**. **New code** and **Disable** sign the person out at
  their next page or request; name, email and role changes apply at once.
- **Built-in accounts:** "CPE Admin" signs in with `ACCESS_CODE_ADMIN` and is
  always an active admin, so that code is always a way back in. Keep it long
  and hard to guess: it can't be disabled. "CPE Test" signs in with
  `ACCESS_CODE_DEVELOPER`, which is optional. Once everyone has their own
  account, disable CPE Test or leave the variable unset to turn the shared
  code off. When both env codes are set they must differ. Drafts made before
  accounts stay with CPE Admin or CPE Test.
- **Roles** (rules in `lib/roles.ts`):

  | Role      | Opens                                                                                   |
  | --------- | --------------------------------------------------------------------------------------- |
  | User      | Drafts, Source Library, Batch drafts, QA agent (Checks, Production, Defects, Rubrics)   |
  | Developer | Everything a User opens, plus **Logs**                                                  |
  | Admin     | Everything, plus Kyron, Accounts, QA escalations, rubric approval, log purge and prices  |

  Users and developers see the whole team's QA checks, defects and render jobs.
- **Migrations `131`–`133`** add the accounts table and the two built-in
  accounts; **`134`** adds the User role. Until they run, both env codes keep
  working and the Accounts page asks you to run `npm run db:migrate`.
- **Invitations** point at the Vercel production address
  (`VERCEL_PROJECT_PRODUCTION_URL`) when it is set, otherwise at the app's own
  address; the page warns when that is localhost.
- Only the admin manages accounts and the Kyron connection. Account changes
  are logged under **Logs →
  Events** (category `auth`); codes and emails never are.

### Kyron MCP connection (development)

The QA agent reads Kyron lesson content through Kyron MCP, which requires a
per-user OAuth sign-in. Kyron identifies the app by a public client metadata
file (CIMD), so that one file must be reachable over HTTPS even though the app
runs on localhost:

1. Sign in with the admin code and open **Kyron connection**.
2. Copy the JSON shown there into a secret GitHub gist named
   `kyron-client.json`.
3. Use the gist's raw address without the commit ID, for example
   `https://gist.githubusercontent.com/USER/GIST_ID/raw/kyron-client.json`,
   as both the file's `client_id` and `KYRON_OAUTH_CLIENT_ID` in `.env.local`.
4. Restart `npm run dev` and choose **Connect Kyron**.

Tokens are encrypted with `TOKEN_ENCRYPTION_KEY` and stored in the database
(`kyron_mcp_connections`, one row), so the sign-in survives restarts and works
on Vercel. A sign-in saved by the earlier file store (`.data/kyron-oauth.json`)
is imported automatically the first time it is needed. **Kyron → Tools** lists
every Kyron MCP tool by area and runs only tools that Kyron marks read-only;
**Kyron → Course content** shows each draft as Kyron returns it and every QA
revision.

Kyron rejects a client file served as plain text: GitHub's raw gist address
returns `text/plain`, so serve the same gist through a JSON-serving mirror (for
example `https://gist.githack.com/USER/GIST_ID/raw/kyron-client.json`) or
GitHub Pages, and use that address as both `client_id` and
`KYRON_OAUTH_CLIENT_ID`. The app asks for `read write`; choose **Reconnect**
after upgrading so QA can write fixes. `QA_KYRON_WRITES` and `QA_KYRON_VIDEO`
control what QA may change and render: `off`, `test-only` (drafts named
"[QA Test] …") or `all`. With `test-only`, any other course says "Video
rendering is turned off on this site (QA_KYRON_VIDEO)" and does not render.
Both default to `all` when unset; rendering also needs
writes, and a course renders only after a person approves its content and
scenes. An explicit value wins over the default, so `QA_KYRON_VIDEO=off` stays
the kill switch: to render, set it to `all` or delete the line in `.env.local`
and in Vercel Production (then redeploy). A course approved while rendering
was off does not render by itself; its page offers **Render now (uses Kyron
credits)** once rendering is on.

### Model calls (Vercel AI Gateway)

All model calls use `gpt-6-luna` through the OpenAI Responses API with the
same reasoning levels (medium; high for the independent verifier), strict JSON
output and `store: false`. To route them through Vercel AI Gateway:

1. In Vercel, open **AI Gateway → API Keys** and create a key.
2. Add it as `AI_GATEWAY_API_KEY` in `.env.local` and in the Vercel project's
   environment variables, then restart `npm run dev`.

With the key set, requests go to `https://ai-gateway.vercel.sh/v1` as
`openai/gpt-6-luna`, pinned to OpenAI as the provider; without it they go to
OpenAI directly with `OPENAI_API_KEY`. **Logs → Usage** records each call's
route. Transcribing an uploaded video (`gpt-4o-transcribe`) is not available
through the gateway's OpenAI API, so it keeps using `OPENAI_API_KEY`; without
that key the narration check is reported as not tested.

### QA agent

Quality checks run inside generation: generating a course setup checks it
against the workspace sources and a revision agent (`gpt-6-luna`) applies safe
fixes, creating the Kyron draft waits for a passing check, and a finished Kyron
draft starts a check of the generated lesson. Results appear in **Quality
checks** on each workspace page, across workspaces under **QA agent**, and costs
and every content version (before/after per field) under **Logs**. See
[docs/QA_AGENT_PLAN.md](docs/QA_AGENT_PLAN.md).

Run `npm run qa:worker` in a second terminal (uses `CRON_SECRET`). It is the
production scheduler: it polls Kyron drafts that are still generating, advances
QA runs and updates each course's production job, so nothing depends on an
open page. **QA agent → Production** shows every course; **QA agent →
Defects** is the defect library.

On Vercel, `vercel.json` runs the same tick every minute as a Cron job
(`GET /api/qa/driver`, authenticated with `CRON_SECRET`). Per-minute Cron jobs
need a Vercel Pro plan; Hobby allows one run a day.

The QA, content-version, log, production-job, defect and Kyron sign-in tables,
Kyron build checks and the video format are migrations `100`–`130`; accounts
are `131`–`134`; `135` turns on row-level security for every table, so
Supabase's Data API (which serves the `public` schema to anyone with the
project's anon key) sees nothing, while the app, which owns the tables, is
unaffected. Every migration is safe to run again: each deploy runs them all.

## Deploying to Vercel

The app is entirely Next.js (App Router pages, Route Handlers and `proxy.ts`);
`next build` produces everything Vercel runs. Vercel runs `vercel-build`
(`package.json`): `scripts/migrate.mjs` applies every migration to
`POSTGRES_URL`, then `next build`. A failed migration fails the deploy, and the
current version stays live. `scripts/qa-worker.mjs` is a local tool only.
Before the first deploy:

0. **Commit everything:** stage with `git add -A` (not `git commit -a`, which
   skips new files), then check that `git status --short` lists nothing new.
   The deploy needs files that start untracked, such as `vercel.json`,
   `app/oauth/` and new migrations.
1. **Sign-in codes:** set `ACCESS_CODE_ADMIN` to a long code that is hard to
   guess: it signs in as CPE Admin, which can't be disabled. The shared staff
   code `ACCESS_CODE_DEVELOPER` (CPE Test) is optional once everyone has their
   own account on the Accounts page; when set, it must differ from the admin
   code.
2. **Environment variables:** add to the Vercel project for **Production
   only** (untick Preview and Development, which Vercel's form selects by
   default; otherwise a local pull would bring the production database and
   codes onto your machine) `ACCESS_CODE_ADMIN`, `ACCESS_CODE_DEVELOPER` (optional), `SESSION_SECRET`,
   `POSTGRES_URL` (the database, step 3), `TOKEN_ENCRYPTION_KEY`,
   `CRON_SECRET`, `KYRON_API_KEY`, `KYRON_API_BASE_URL`, `QA_*`, `OPENAI_*`
   and `AI_GATEWAY_API_KEY`. Check the AI Gateway key still has budget (AI
   Gateway → Budgets & Spend), or give production its own key. Leave out
   `KYRON_OAUTH_CLIENT_ID` and `APP_BASE_URL`: the site uses its Vercel
   production address and serves its own Kyron client file at
   `/oauth/kyron-client.json`. (Set `APP_BASE_URL` only for a custom domain.)
   **Blob:** do not copy `BLOB_STORE_ID` by hand. Connect the Blob store to
   the project for Production (Storage → the store → Connect Project), then
   check that `BLOB_STORE_ID` and `BLOB_WEBHOOK_PUBLIC_KEY` both appear under
   Environment Variables; add the key from the store's settings if it is
   missing. Without them every upload is refused.
3. **Database:** a Supabase project (since Dec 7, 2026; Neon before). Set
   `POSTGRES_URL` to its Transaction pooler string (Supabase → Connect →
   Connection string, port 6543, with the database password filled in). Adding
   Supabase from Vercel's Storage tab sets it for you. Each deploy runs the
   migrations before building, so the tables are created on the first deploy
   and kept up to date by every later one. The app connects with TLS and does
   not check the issuer of Supabase's own certificates.
4. **Scheduler:** `vercel.json` adds the Cron job; Vercel sends `CRON_SECRET`.
   Each tick drives QA runs for up to 45 s, so a run nobody has open moves on
   every few seconds while it has work, and waits 30 s after a failed step.
5. **Kyron:** after the first deploy, open the site at its **production
   address** (the Kyron page shows the redirect address it uses), sign in with
   the admin code, open **Kyron**, choose **Connect Kyron** and approve. Started
   from a preview or deployment URL the sign-in cannot finish. That is the
   only Kyron step: staff never sign in to Kyron, and every QA run uses this
   one connection. Each Kyron client ID keeps its own sign-in, so local
   development and the site do not overwrite each other. Some QA checks
   start again by themselves within a few minutes of connecting: those that
   stopped in the last week because Kyron was not connected (or its sign-in
   stopped working), and that nobody had approved.

Vercel Deployment Protection must not block `/oauth/kyron-client.json` (Kyron
reads it during sign-in) or `/api/qa/driver` (the Cron job). Model calls stop
with "API key budget exceeded" when the AI Gateway key reaches its budget; raise
it in Vercel under **AI Gateway → Budgets & Spend**.

Known gaps:

- Uploading a video for a QA run's narration check is turned off on the
  deployed site: Vercel refuses request bodies over 4.5 MB and keeps no files
  (`QA_DATA_DIR` is local disk). Kyron renders are not affected: they are
  checked through their captions and never stored.
- Batch course-setup generation runs from the open batch page, one file per
  request; reopening the page continues the rest.
- A QA step that Vercel stops at its 300-second limit counts as a failure:
  it is tried once more (a render check up to six times), then the run stops
  or the check is marked not tested.

## Project structure

- `app`: pages and thin Route Handlers
- `features`: browser-facing workflows and UI
- `server`: database, identity, AI, and Kyron integrations
- `database/migrations`: idempotent Postgres migrations, run by every Vercel
  deploy
- `components/ui`: shared shadcn/ui components
- `types`: browser/server API contracts

## Main routes

- `/sign-in`: access-code sign-in
- `/accounts`: admin only; add accounts, give out codes, edit, disable and
  enable them
- `/qa`: QA agent checks, production jobs (`/qa/production`), escalations (course setups and pasted lessons), defects (`/qa/defects`) and rubrics;
  each run's QA record is `/qa/runs/[id]`
- `/kyron`: admin Kyron MCP connection, course content and QA revisions (`/kyron/content`), and the tool catalog (`/kyron/tools`)
- `/drafts`: workspace management and status filters; **View details** opens a
  built course straight on Check content & scenes
- `/drafts/new`: start a draft from one prompt box and its files; sending it
  opens the plan, which is drafted automatically
- `/drafts/[id]`: generate, edit, submit, and monitor a draft; when Kyron
  finishes a build watched here, the page opens Check content & scenes
- `/drafts/[id]/review`: Check content & scenes: the course content to approve
  before its videos are rendered
- `/sources`: upload and manage reusable source files
- `/batches`: create and manage one workspace per selected source file
- `/design-preview`: static fake-data UI reference; it is not a real workflow

## Known limitations

- DOCX, PDF, and PPTX files up to 50 MB can be analyzed for AI course setup
  generation. Scanned PDFs require OCR and are not supported yet.
- Batch generation runs from the open batch page, one workspace per request,
  rather than a durable background workflow; the limit is 20 workspaces per
  batch.
- Kyron folder selection and placement are documented by the public API but
  are not yet implemented or live-tested in the launcher. See the
  [folder API notes](docs/KYRON_API_NOTES.md#folder-support--document-reviewed-september-14-2026).
- Generated-content reads and detailed editing still require additional Kyron
  public API support.
- Publishing and Kyron asset deletion are intentionally not implemented.

## Verification

```bash
npm run lint
npm run typecheck
npm run build
```
