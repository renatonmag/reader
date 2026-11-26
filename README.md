# LLM Wiki

A Nuxt 4 app where an agent turns your sources into a linked markdown wiki ([PRD](docs/PRD%20LLM%20Wiki%20Agent.md)). Built so far: sign-in (F1) and creating, renaming and deleting wikis (F2). The original PDF reader prototype lives at `/reader`: it reads a PDF and starts chat threads about parts of it, built on the Vercel AI SDK (v7).

```
┌─────────────┬──────────────────────┬──────────────────────┐
│ Chats       │ Active thread        │ PDF                  │
│ (per PDF)   │ (useChat stream)     │ (pdf.js + text layer)│
└─────────────┴──────────────────────┴──────────────────────┘
```

## Run

```bash
npm install
npm run dev
```

Open http://localhost:3000 and sign in (see below). The home page lists your wikis; the PDF reader is at `/reader`.

## Sign-in (F1)

The app has one owner and no sign-up page ([PRD](docs/PRD%20F1%20Single-User%20Login.md)).
[Better Auth](https://www.better-auth.com) runs inside Nitro at `/api/auth/*`. Supabase is only the Postgres host: its auth tables live in the `app` schema, with RLS on and no Data API access.
Every `/api/*` route except `/api/auth/*` returns `401` without a session (`server/middleware/auth.ts`).

First-time setup:

```bash
cp .env.example .env          # then fill in BETTER_AUTH_SECRET and OWNER_EMAIL
npx supabase start            # local Postgres on :54322 (needs Docker)
npx supabase migration up     # applies supabase/migrations/
npm run auth:owner            # asks for the owner's password
```

| Command | Does |
| --- | --- |
| `npm run auth:owner` | Creates the owner (`OWNER_EMAIL`); refuses if one exists |
| `npm run auth:owner -- --reset-password` | New password; signs out every device |
| `npm run auth:sql` | Prints the SQL Better Auth needs after a config/plugin change, for a new migration |
| `npm run db:push` | Applies migrations to the linked hosted Supabase project |

Passkeys can be added under the account menu (bottom-left) → **Security**. Sign-in is rate-limited to 5 attempts per 15 minutes per IP; set `TRUST_PROXY=1` only behind a reverse proxy.

## Wikis (F2)

Each wiki is a bare git repo at `<WIKI_DATA_DIR>/<id>.git` (default `./data/wikis`) plus a row in `app.wiki` ([PRD](docs/PRD%20F2%20Wiki%20Lifecycle.md)). The server needs the `git` binary. A new wiki's first commit holds `SCHEMA.md`, `index.md`, `wiki/welcome.md` and `raw/` (there is no `log.md`; commit messages are the log), seeded from a template in `server/templates/<id>/`.

Renaming changes only the name and URL (old URLs redirect). Deleting needs the wiki's name typed, then moves the repo to `<WIKI_DATA_DIR>/.trash/`:

| Command | Does |
| --- | --- |
| `npm run wiki:restore -- <id or slug>` | Brings a deleted wiki back with its history |
| `npm run wiki:purge` | Permanently removes wikis deleted more than 30 days ago (asks first; `--yes` for cron, `--dry-run`, `--days N`) |

After pulling F2, apply its migration with `npx supabase migration up` (local) or `npm run db:push` (hosted).

## Using the PDF reader


- **Ask about text:** select text in the PDF, then click **Ask about selection**.
- **Ask about pages:** tick the checkbox above one or more pages, then click **Ask about N pages**.
- **Ask about the document:** click **+ New** in the chat list.

Each thread keeps its context (the selected text, or the extracted text of the chosen pages) and sends it with every request.
Threads are saved in `localStorage` and grouped by PDF (file name + size). The open PDF is kept in IndexedDB, so it reopens after a reload.

## The LLM is a stub

No real model is ever called. `server/utils/stub-model.ts` implements the AI SDK `LanguageModelV4` spec. It streams back a canned reply that echoes your question and the context it received.
The rest of the pipeline is the real one: `streamText` → UI message stream → `useChat`.

To plug in a real model, edit `server/utils/llm.ts`:

```ts
import { anthropic } from '@ai-sdk/anthropic'
// ...
if (mode === 'live') return anthropic('claude-sonnet-5-5')
```

and run with `NUXT_LLM_MODE=live`.

## Layout

| Path | What it does |
| --- | --- |
| `app/pages/index.vue`, `app/pages/w/[slug].vue` | Wiki list; wiki workspace (page tree, read-only viewer) |
| `app/components/wiki/` | New-wiki dialog and template picker, card, rename field, delete dialog |
| `server/api/wikis/`, `server/api/templates.get.ts` | Wiki API |
| `server/utils/wiki-repo.ts`, `server/utils/wikis.ts` | Git repo on disk; `app.wiki` rows kept in step with it |
| `server/templates/` | The five wiki templates |
| `app/pages/reader.vue` | PDF reader: three-column layout, PDF loading, creating threads |
| `app/pages/login.vue`, `app/pages/settings/security.vue` | Sign-in; passkeys and signed-in devices |
| `app/middleware/auth.global.ts` | Sends signed-out visitors to `/login` |
| `server/utils/auth.ts`, `server/middleware/auth.ts` | Better Auth config; the `/api` session guard |
| `app/components/ChatSidebar.vue` | Left column: the threads for the open PDF |
| `app/components/ChatThread.vue` | Center: one thread, driven by `useChat` from `@ai-sdk/vue` |
| `app/components/PdfViewer.vue` | Right: lazily rendered pages, page checkboxes, selection bubble |
| `app/composables/useChats.ts` | Thread store and persistence |
| `server/api/chat.post.ts` | Builds instructions from the context, streams the reply |
| `server/utils/llm.ts` | Picks the model (stub only for now) |