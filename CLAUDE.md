# LLM Wiki

A Nuxt 4 app where an agent turns sources into a linked markdown wiki. Specs live in `docs/` (PRD per feature: F1 login, F2 wiki lifecycle, F3 URL ingest, F4 PDF ingest). The original PDF reader prototype is at `/reader`.

## Stack

- **Nuxt 4** as a client-side SPA (`ssr: false`); Nitro serves the shell and `/api/*` only.
- **Vue 3.5**, **TypeScript 6**, `vue-tsc` for type checks.
- **Tailwind CSS 4** (Vite plugin) + **shadcn-vue** / **reka-ui** components in `app/components/ui` (no prefix: `<Button>`, not `<UiButton>`). Icons from `@lucide/vue`.
- **Milkdown** for markdown editing, **pdfjs-dist** for the PDF reader and for PDF ingest (F4), where it runs in a `worker_threads` worker loaded by path at runtime; `nuxt.config.ts` lists its files in `nitro.externals.traceInclude` so the build ships them.
- **Vercel AI SDK v7** (`ai`, `@ai-sdk/vue`): `streamText` on the server, `useChat` on the client. The model is a stub (`server/utils/stub-model.ts`); `server/utils/llm.ts` is the only place that picks a model (`NUXT_LLM_MODE`).
- **Better Auth** (+ passkey plugin) running inside Nitro at `/api/auth/*`. Single owner account, no sign-up. Every other `/api/*` route needs a session (`server/middleware/auth.ts`).
- **Postgres via `pg`** (one pool in `server/utils/db.ts`, `search_path=app,public`). All app tables live in the `app` schema with RLS on and no Data API access. Supabase is only used as the Postgres host, not for its auth or APIs.
- **Wikis on disk**: one bare git repo per wiki at `<WIKI_DATA_DIR>/<id>.git` (default `./data/wikis`), driven by the system `git` binary. Rows in `app.wiki` are kept in step with the repos. Sources (F3, F4): markdown in git (`raw/<slug>.md` + the append-only `raw/sources.json`), fetched HTML, uploaded PDFs and images in a content-addressed blob store (`BLOB_DATA_DIR`, default `./data/blobs`), rows in `app.source`. Binaries never go in git (`commitFiles` refuses them under `raw/`).
- **zod** for validation; `tsx` runs the scripts in `scripts/`.
- **Vitest** (`npm test`): unit tests, converter golden files in `test/fixtures/ingest/` (`npm run test:golden` rewrites them; PDF fixtures are built in code by `test/helpers/make-pdf.ts`), and integration tests that need the local Supabase stack running.

## Supabase runs locally in Docker

Development uses the Supabase CLI's local stack, which runs in Docker. Docker must be running before the app or any DB script will work.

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

## User flow scripts (`scripts/`)

Operator tasks that have no UI. They read `.env`, talk to the same Postgres and wiki storage as the server, and reuse `server/utils/*` (so those modules must stay importable from plain Node: no Nitro auto-imports in `db.ts`, `auth.ts`, `env.ts`, `wiki-repo.ts`, `wikis.ts`).

| Command | Flow |
| --- | --- |
| `npm run auth:owner` | Create the single owner (`OWNER_EMAIL`); prompts for a password; refuses if a user exists |
| `npm run auth:owner -- --reset-password` | Set a new password and sign out every device |
| `npm run auth:owner -- --name "Ada"` | Set the owner's display name |
| `npm run auth:sql` | Print the SQL Better Auth needs after an auth config/plugin change, to paste into a new migration |
| `npm run wiki:restore -- <id or slug>` | Restore a deleted wiki from `<WIKI_DATA_DIR>/.trash/` |
| `npm run wiki:purge` | Permanently remove wikis deleted more than 30 days ago (asks first; `--yes`, `--dry-run`, `--days N`) |

`auth:owner` and `wiki:purge` are interactive; `wiki:purge` without `--dry-run` deletes data irreversibly, so don't run it without asking.

## Layout

- `app/pages/` — `index.vue` (wiki list), `w/[slug].vue` (wiki workspace), `login.vue`, `settings/security.vue`, `reader.vue` (PDF prototype)
- `app/components/wiki/`, `app/composables/` — wiki UI and client state
- `server/api/` — wiki, templates, chat and auth routes
- `server/utils/` — auth, db, env, wiki repo/store, sources, blob store, LLM; `server/utils/ingest/` — URL ingest (safe fetch, conversion), PDF ingest (worker reader, layout converter), shared commit/lock code
- `server/templates/<id>/` — wiki templates (served as Nitro server assets)
- `server/plugins/` — boot checks (auth env, git + data dir, blob dir, orphan and source sweeps)
- `shared/types.ts` — types shared by app and server
