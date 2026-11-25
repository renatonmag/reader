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

Open http://localhost:3000. Then drop in a PDF, click **Open PDF**, or open the bundled sample.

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
| `app/app.vue` | Three-column layout, PDF loading, creating threads |
| `app/components/ChatSidebar.vue` | Left column: the threads for the open PDF |
| `app/components/ChatThread.vue` | Center: one thread, driven by `useChat` from `@ai-sdk/vue` |
| `app/components/PdfViewer.vue` | Right: lazily rendered pages, page checkboxes, selection bubble |
| `app/composables/useChats.ts` | Thread store and persistence |
| `server/api/chat.post.ts` | Builds instructions from the context, streams the reply |
| `server/utils/llm.ts` | Picks the model (stub only for now) |
