# LLM Wiki

A Nuxt 4 app where an agent turns sources into a linked markdown wiki. Specs live in `docs/` (PRD per feature: F1 login, F2 wiki lifecycle, F3 URL ingest, F4 PDF ingest, F5 pasted text, F6 agent ingest run (Claude Agent SDK with its built-in tools on a copy of the wiki, in a per-run Docker sandbox, on the owner's subscription, not the Vercel AI SDK); plus *Wiki Storage Without Git*, which replaced F2's git storage). The original PDF reader prototype is at `/reader`.

## Stack

- **Nuxt 4** as a client-side SPA (`ssr: false`); Nitro serves the shell and `/api/*` only.
- **Vue 3.5**, **TypeScript 6**, `vue-tsc` for type checks.
- **Tailwind CSS 4** (Vite plugin) + **shadcn-vue** / **reka-ui** components in `app/components/ui` (no prefix: `<Button>`, not `<UiButton>`). Icons from `@lucide/vue`.
- **Milkdown** for markdown editing, **pdfjs-dist** for the PDF reader and for PDF ingest (F4), where it runs in a `worker_threads` worker loaded by path at runtime; `nuxt.config.ts` lists its files in `nitro.externals.traceInclude` so the build ships them.
- **Vercel AI SDK v7** (`ai`, `@ai-sdk/vue`): only for the `/reader` prototype's `/api/chat` (`streamText`, `useChat`). The model is a stub (`server/utils/stub-model.ts`); `server/utils/llm.ts` picks it (`NUXT_LLM_MODE`).
- **Agent runs (F6)**: `server/lib/agent/` (plain Node, like the wiki library) is the queue (`app.agent_run`, claimed with `skip locked`, woken by `NOTIFY`), the worker, the run and its finish step, events (`app.agent_run_event`, streamed over SSE), and the runners. `AGENT_RUNTIME=sdk` runs the **Claude Agent SDK** in the `llmwiki-agent` Docker image (`docker/agent/`, built with `npm run agent:image`, tag = the SDK version pinned in `docker/agent/package.json`): one container per run, `--network none`, non-root, a copy of the wiki at `/wiki`, and a model proxy on a Unix socket that adds the owner's `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`) or `ANTHROPIC_API_KEY`, so no secret enters the container. At the end only changes to `wiki/**/*.md` and `index.md` are kept, put through the run stage and applied as one `run.applied` change. `AGENT_RUNTIME=fake` (tests, and dev without a token) is a scripted runner that edits the copy directly (`FAKE_AGENT_SCRIPT`, `FAKE_AGENT_DELAY_MS`). `AGENT_WORKER=inline` (default, a Nitro plugin) / `separate` (`npm run agent:worker`) / `off`. The SDK isn't a dependency of the app itself; the host reads its messages with its own types (`server/lib/agent/runner.ts`).
- **Better Auth** (+ passkey plugin) running inside Nitro at `/api/auth/*`. Single owner account, no sign-up. Every other `/api/*` route needs a session (`server/middleware/auth.ts`).
- **Postgres via `pg`** (one pool in `server/utils/db.ts`, `search_path=app,public`). All app tables live in the `app` schema with RLS on and no Data API access. Supabase is only used as the Postgres host, not for its auth or APIs.
- **Wikis on disk**: one plain directory per wiki at `<WIKI_DATA_DIR>/<id>/` (default `./data/wikis`), no git and no history. `server/lib/wiki/` is the only code that touches it: lifecycle, reads, the per-wiki lease (`app.wiki_lock`, one writer at a time across processes, `409 busy` / `409 run_active`), and `change()`, the one write path (rules → journal → apply → one `app.wiki_activity` row). Agent runs (F6) write into a run stage and apply it as one change, with no review. Rows in `app.wiki` are kept in step with the directories. Sources (F3, F4, F5): markdown in the wiki (`raw/<slug>.md` + the append-only `raw/sources.json`; pasted-text sources are the exception, edited in place by the owner and saved 400 ms after typing stops, see `server/utils/ingest/text.ts`), fetched HTML, uploaded PDFs and images in a content-addressed blob store (`BLOB_DATA_DIR`, default `./data/blobs`), rows in `app.source`. Binaries never go in the wiki (the rules allow only markdown and the manifest).
- **zod** for validation; `tsx` runs the scripts in `scripts/`.
- **Vitest** (`npm test`): unit tests, converter golden files in `test/fixtures/ingest/` (`npm run test:golden` rewrites them; PDF fixtures are built in code by `test/helpers/make-pdf.ts`), and integration tests that need the local Supabase stack running.

## Supabase runs locally in Docker

Development uses the Supabase CLI's local stack, which runs in Docker. Docker must be running before the app or any DB script will work. Real agent runs (F6, `AGENT_RUNTIME=sdk`) need Docker too, and the image: `npm run agent:image`.

```bash
npm run db:start              # = supabase start (Docker); Postgres on 127.0.0.1:54322
npx supabase migration up     # apply supabase/migrations/ to the local DB
npx supabase stop             # stop the containers
```

- Local `DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres`; Studio on :54323.
- Config is `supabase/config.jsonc`; migrations are in `supabase/migrations/`.
- `npm run db:push` targets the **linked hosted** project, not the local Docker DB. Don't run it unless asked.
- New schema changes go in a new timestamped migration file, never by editing an applied one.

## Running

```bash
cp .env.example .env    # BETTER_AUTH_SECRET, OWNER_EMAIL, DATABASE_URL, BETTER_AUTH_URL
npm install
npm run dev             # http://localhost:3000
```

`.claude/launch.json` has preview configs: `dev` (:3000), `dev-3001`, `dev-auth` (:3005), and `dev-supabase-local` (:3005 pointed at the local Docker Postgres). Use those with the preview tools rather than starting servers from Bash.

Before starting a dev server, check whether one is already listening on port 3000 (e.g. `curl -sI http://localhost:3000` or `ss -ltn 'sport = :3000'`). If it is, use that server (Nuxt hot-reloads your edits) and don't start another one, on 3000 or any other port.

## User flow scripts (`scripts/`)

Operator tasks that have no UI. They read `.env`, talk to the same Postgres and wiki storage as the server, and reuse `server/utils/*` (so those modules must stay importable from plain Node: no Nitro auto-imports in `db.ts`, `auth.ts`, `env.ts`, or anything under `server/lib/`).

| Command | Flow |
| --- | --- |
| `npm run auth:owner` | Create the single owner (`OWNER_EMAIL`); prompts for a password; refuses if a user exists |
| `npm run auth:owner -- --reset-password` | Set a new password and sign out every device |
| `npm run auth:owner -- --name "Ada"` | Set the owner's display name |
| `npm run auth:sql` | Print the SQL Better Auth needs after an auth config/plugin change, to paste into a new migration |
| `npm run wiki:restore -- <id or slug>` | Restore a deleted wiki from `<WIKI_DATA_DIR>/.trash/` |
| `npm run wiki:purge` | Permanently remove wikis deleted more than 30 days ago (asks first; `--yes`, `--dry-run`, `--days N`) |
| `npm run agent:image` | Build the F6 agent sandbox image (`llmwiki-agent:<SDK version>`) |
| `npm run agent:worker` | Run the F6 worker on its own (with `AGENT_WORKER=separate` in the web process) |

`auth:owner` and `wiki:purge` are interactive; `wiki:purge` without `--dry-run` deletes data irreversibly, so don't run it without asking.

## Resetting local wiki data

Wikis made before the move off git can't be read (the server refuses to boot while `<id>.git` folders remain). To start over: stop the dev server, delete `data/wikis` and `data/blobs` (or `WIKI_DATA_DIR` / `BLOB_DATA_DIR`), then `npx supabase migration up`. The `20261127120000` migration deletes every wiki row; the owner account stays.

## Layout

- `app/pages/` — `index.vue` (wiki list), `w/[slug].vue` (wiki workspace), `login.vue`, `settings/security.vue`, `reader.vue` (PDF prototype)
- `app/components/wiki/`, `app/composables/` — wiki UI and client state
- `server/api/` — wiki, templates, chat and auth routes
- `server/lib/agent/` — the agent run library (F6); `server/utils/agent.ts` re-exports what routes use. `docker/agent/` — the sandbox image (`Dockerfile`, `runner.mjs`, which also has `--probe`, the escape checks)
- `server/lib/wiki/` — the wiki library (see *Wikis on disk*); `server/utils/wiki.ts` re-exports its public API for Nitro auto-imports. It lives outside `server/utils/` because Nitro auto-imports every export under `server/utils/`, nested folders included
- `server/utils/` — auth, db, env, sources, blob store, templates, LLM; `server/utils/ingest/` — URL ingest (safe fetch, conversion), PDF ingest (worker reader, layout converter), the shared ingest session (`session.ts`: lease, deadline, save)
- `server/templates/<id>/` — wiki templates (served as Nitro server assets)
- `server/plugins/` — boot checks (auth env, data dir, blob dir, leftover git repos), journal replay of interrupted changes, orphan, lease and source sweeps
- `shared/types.ts` — types shared by app and server
