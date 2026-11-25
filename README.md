# PDF Reader

A Nuxt 4 app for reading a PDF and starting chat threads about parts of it, built on the Vercel AI SDK (v7).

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

Open http://localhost:3000 and sign in (see below). Then drop in a PDF, click **Open PDF**, or open the bundled sample.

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

## Using it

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
| `app/pages/index.vue` | Three-column layout, PDF loading, creating threads |
| `app/pages/login.vue`, `app/pages/settings/security.vue` | Sign-in; passkeys and signed-in devices |
| `app/middleware/auth.global.ts` | Sends signed-out visitors to `/login` |
| `server/utils/auth.ts`, `server/middleware/auth.ts` | Better Auth config; the `/api` session guard |
| `app/components/ChatSidebar.vue` | Left column: the threads for the open PDF |
| `app/components/ChatThread.vue` | Center: one thread, driven by `useChat` from `@ai-sdk/vue` |
| `app/components/PdfViewer.vue` | Right: lazily rendered pages, page checkboxes, selection bubble |
| `app/composables/useChats.ts` | Thread store and persistence |
| `server/api/chat.post.ts` | Builds instructions from the context, streams the reply |
| `server/utils/llm.ts` | Picks the model (stub only for now) |