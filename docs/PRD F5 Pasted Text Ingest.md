# PRD: F5 Ingest from Pasted Text

Nov 26, 2026 · @Renato Magalhães · Parent: [PRD LLM Wiki Agent](./PRD%20LLM%20Wiki%20Agent.md) · Depends on: [F3 URL Ingest](./PRD%20F3%20URL%20Ingest.md), [F4 PDF Ingest](./PRD%20F4%20PDF%20Ingest.md) · Priority: P0

## Overview

F5 is the third way a source gets into a wiki, and the one that always works. When a page needs a login, a PDF is a scan, or the text is in an email, a chat or a notes app, the owner pastes it.

The owner right-clicks **Sources** in the page tree and picks **New page**. A draft appears under Sources and opens in the reader as an editable Milkdown editor, the same one the `/reader` prototype uses for notes. The owner pastes text, rich or plain, gives it a title, tidies it if needed, and clicks **Add to sources**. The text is saved to `raw/<slug>.md` with a line in `raw/sources.json`, as one change, just like F3 and F4 do it.

F5 reuses everything F3 and F4 built: the manifest, the `app.source` table, the source format, `ingest/session.ts` (lease, deadline, save, front matter, activity details), the `POST …/sources` route and its SSE protocol. What's new is the context menu on the tree, drafts, the editable editor in the workspace, and server-side cleanup of pasted markdown.

F5 is built on the storage from [Wiki Storage Without Git](./PRD%20Wiki%20Storage%20Without%20Git.md): wikis are plain folders written through the wiki library, each source is one *change* with a `source.added` activity row, and there is no git.

Like F3 and F4, F5 stops at the source. The agent run is F6, and review is F7.

**Where F5 sits in the core loop**

| Step (parent PRD, *Ingest a source*) | Feature |
| --- | --- |
| 1. Paste text, optional instruction | **F5** (F3: URL, F4: PDF) |
| 2. Convert to markdown, store in `raw/` | **F5**, reusing F3's storage |
| 3. Agent run streams plan and page writes | F6 |
| 4–5. Changeset review, accept or reject | F7 |

### Storage

| What | Lives in | Path or key |
| --- | --- | --- |
| A draft, while being written | The browser (IndexedDB), per wiki | `drafts/<wikiId>/<draftId>` |
| Saved markdown (immutable) | The wiki folder | `raw/<slug>.md` |
| Manifest line | The wiki folder | `raw/sources.json` (`kind: "text"`, no `hash`) |
| Listing, dedup, run input | Postgres `app.source` | Rebuilt from the manifest if lost |

- **Nothing in the blob store.** There's no original file: the markdown *is* the source. The manifest already allows `hash` to be absent for `kind: "text"`.
- **Drafts never touch the wiki.** Sources in `raw/` are immutable (the storage rules refuse a second write), and each source is one change with one activity row. Saving an empty file on **New page** and rewriting it on every keystroke would break both. So the draft lives in the browser until **Add to sources**, then lands as one change.

## Goals and non-goals

**Goals**

1. From a right-click on **Sources** to a saved source in under 10 s, plus the time to paste.
2. Pasting from a web page, Google Docs, Notion, Word or an email keeps headings, paragraphs, lists, links, emphasis, code and tables as markdown. Pasting plain text or markdown keeps it as is.
3. The saved file is clean markdown with no raw HTML, no tracking or `javascript:` links, and no images pointing at other sites.
4. A draft is never lost by switching files, reloading or closing the tab. It stays until the owner adds or discards it.
5. Adding a text source is one change with one `.md` file and one manifest line, the same shape as F3 and F4.
6. Every step works by keyboard and on a phone, where there's no right-click.

**Non-goals**

- Editing a source after it's added. Sources are immutable. To fix one, add a corrected copy (a *snapshot*) or wait for F9, which edits wiki pages, not sources.
- Creating wiki pages (`wiki/…`) from the tree. That's F9's **New page** on the `wiki` folder. F5 only adds the menu to **Sources**; F9 can reuse the same menu.
- Images. Pasted images are dropped and replaced with a short note (see *Paste rules*). Saving them to the blob store is P1.
- Syncing drafts across devices. A draft lives in the browser that made it.
- Collaborative editing, comments, or version history of a draft.
- Importing `.md`, `.txt` or `.docx` files (F16, F25).

## User stories

| # | As the owner I want to… | So that… |
| --- | --- | --- |
| U1 | right-click **Sources** and pick **New page** | adding pasted text is where I already look for sources |
| U2 | paste a rich page and see it formatted, not as HTML soup | I can check it came through before I add it |
| U3 | edit the pasted text before adding it (cut the nav, the comments, the ads) | the agent only reads what matters |
| U4 | give it a title, or have one picked from the first heading | the tree shows something I recognize |
| U5 | leave a draft and come back to it later | a half-pasted source isn't lost when I click elsewhere |
| U6 | be told when I've already added this exact text | I don't add duplicates by accident |
| U7 | leave an optional instruction ("only the pricing section matters") | the agent run (F6) knows what I care about |
| U8 | do all of this on my phone | I can save a source from wherever I read it |

## Key flows

**Start a page**

1. The owner right-clicks the **Sources** folder in the tree (or focuses it and presses the context-menu key or Shift+F10). A context menu opens with **New page** (`FilePlusIcon`).
2. **New page** creates a draft with a fresh id, saves it to IndexedDB, adds it to the top of **Sources**, expands the folder and selects it. The URL becomes `/w/<slug>?draft=<draftId>`.
3. The reader shows the draft: a **Title** field (placeholder *Untitled*), an editable Milkdown editor with the cursor in it, and a bar with **Add to sources**, an **Instruction** toggle (as in F3) and **Discard**. The empty editor says *Paste or type the text of your source.*

**Paste and tidy**

4. The owner pastes. Milkdown's clipboard plugin turns HTML on the clipboard into markdown nodes; plain text that looks like markdown is parsed as markdown; anything else becomes paragraphs. See *Paste rules* for what's kept.
5. If **Title** is empty, it's filled from the first heading in the text, else from the first line (cut to 120 characters). The owner can change it.
6. The owner edits freely: delete blocks, fix headings, cut boilerplate. Every change is saved to IndexedDB after 500 ms. The bar shows *Draft saved* or *1,240 words*.

**Add it**

7. **Add to sources** (or Ctrl/Cmd+Enter) sends `POST /api/wikis/:id/sources { kind: 'text', title, markdown, instruction?, allowDuplicate? }` with `Accept: text/event-stream`, through `useSources().add()`. Progress is short: *Cleaning up… → Saving…*
8. On success the draft is deleted from IndexedDB, the tree refreshes, the new source replaces the draft in **Sources** and opens read-only in the viewer, and the agent panel shows the source card ("Pasted · 1,240 words").
9. On failure the draft stays, editable, with the error inline (see *Errors*). Nothing is lost.

**Leave and come back**

- Selecting another file keeps the draft. It stays in the tree, in italics, with a *Draft* label, newest first above the saved sources.
- Reloading or reopening the wiki reads drafts from IndexedDB and shows them again.
- Right-clicking a draft gives **Discard draft**. Discarding a draft with text asks first ("Discard *Untitled*? Its text will be lost."). An empty draft is discarded without asking, and an empty draft that loses focus to another file is discarded silently, so the tree doesn't fill with *Untitled* entries.

**Without right-click**

- **Add a source** gets its third tab, **Text**, as F4 planned. It holds a short line and a **New page** button that does step 2. This is the path on phones (iOS Safari fires no `contextmenu` on long-press) and in the **Add source** dialog on narrow screens.
- The **Sources** folder always shows, even in a wiki with no sources yet, with an empty state (*No sources yet*). Today it only appears once `raw/` exists, which would leave nothing to right-click in a new wiki.

**Duplicate text**

Same as F3 and F4, keyed by the hash of the cleaned markdown body (see *Dedup*). The bar shows "Already added on *Nov 20* as *raw/pricing-notes.md*" with **Open** and **Add again**. **Add again** sends `allowDuplicate: true` and makes a snapshot. Changing one word gives a different hash, so an edited version is not a duplicate.

## The editor

The workspace reuses `app/components/MarkdownEditor.vue`, the one `/reader` mounts for editable notes: Milkdown core with CommonMark, GFM, history, clipboard and listener, styled by `.md-editor`. Today the workspace mounts it with `readonly`. A draft mounts it without, and listens to `change`, exactly as `/reader` does:

```vue
<MarkdownEditor :key="`draft:${draft.id}`" class="note" :markdown="draft.markdown" @change="drafts.update(draft.id, { markdown: $event })" />
```

Changes to the component:

| Change | Why |
| --- | --- |
| `placeholder` prop, shown on an empty doc | *Paste or type the text of your source.* |
| `autofocus` prop | The cursor is in the editor after **New page** |
| Emit `paste` with the pasted plain text's first line | Fills an empty **Title** |
| A paste transform (see *Paste rules*) | Keeps what the server would keep, so the preview matches what's saved |
| Keep `readonly` read only at mount | A draft becoming a source remounts it by key, so no live toggle is needed |

Milkdown is the right tool here, not a `<textarea>`: rich paste is the whole point, and the owner sees the result rendered, the same way the source will look in the viewer afterwards.

## Paste rules

The client transform and the server cleanup apply the same rules, from one module in `shared/`, so what the owner sees in the draft is what gets saved.

| Pasted | Becomes |
| --- | --- |
| Headings, paragraphs, lists, task lists, quotes, code, tables, emphasis, strike, line breaks | Kept as markdown (CommonMark + GFM) |
| Links with `http:`, `https:`, `mailto:` or a `#anchor` | Kept; tracking parameters (`utm_*`, `fbclid`, `gclid`, `mc_eid`) removed |
| Links with other schemes (`javascript:`, `data:`, `file:`, `vbscript:`) | Text kept, link dropped |
| Images (remote URL or `data:`) | Dropped, replaced by `*[Image: <alt>]*` when there's alt text, else nothing |
| Raw HTML (inline or block) | Dropped; its text content is kept |
| Front matter at the top of the paste (`---` … `---`) | Kept as a fenced `yaml` code block, so it can't clash with the source's own front matter |
| Runs of blank lines, trailing spaces, non-breaking spaces, zero-width characters | Tidied by F3's `tidy` |
| Smart quotes, emoji, any Unicode text | Kept |

Web pages pasted from the browser bring nav, footers and share buttons along. F5 doesn't guess what to cut, because the owner can see it and delete it. The F3 extractor is for whole pages; a paste is already a selection.

## The source format

### Source markdown (`raw/<slug>.md`, in the wiki folder)

**Slug.** From the title, using `sourceSlug` (60 characters, `-2`, `-3` on collision). An empty slug → `pasted-<yyyy-mm-dd>`.

**Title.** The **Title** field, trimmed, 1–200 characters, control characters removed. Required: **Add to sources** is disabled until the field or the auto-fill has one.

**Front matter**

```yaml
---
source_id: 01jdx3k9q2m4
kind: text
title: "Pricing notes from the Acme call"
added_at: 2026-11-26T14:02:11Z
word_count: 1240
snapshot_of: null
---
```

No `url`, `filename` or `pages`. P1 adds an optional `from` field (see *Functional requirements*).

**Body rules**

- Starts with `# <title>`. If the text's own first heading is the same as the title, it's dropped, so the title doesn't appear twice.
- Headings in the text are shifted so none is above `##`, as in F4.
- The paste rules above, applied again on the server.
- Ends with the F3-style footer: `---` then `Pasted on <date>.`

### The manifest line

```json
{"id":"01jdx3k9q2m4","kind":"text","path":"raw/pricing-notes-from-the-acme-call.md","title":"Pricing notes from the Acme call","assets":[],"added":"2026-11-26"}
```

The schema covers it unchanged: `kind: "text"` is allowed, `hash` and `url` are absent, `assets` is empty.

### Dedup

The dedup key is the SHA-256 of the cleaned body (after the paste rules and `tidy`, before the title heading, front matter and footer are added). So pasting the same text twice with different titles is still a duplicate, and the hash doesn't change with the date in the footer. It's stored in a new `content_hash` column, since `original` names a blob and text has none.

### Limits

| Limit | Value | When exceeded |
| --- | --- | --- |
| Request body | 1.2 MB | `413 too_large` before parsing |
| Markdown after cleanup | 1 MB (F3's cap) | `413 too_large`, "This text is too long to add as one source (over 1 MB). Split it into parts." |
| Text found | At least 1 word after cleanup | `422 empty_text` |
| Title | 1–200 characters | `400`, inline on the field |
| Instruction | 500 characters (F3) | `400`, inline |
| Drafts per wiki | 20 | **New page** says "You have 20 drafts. Add or discard one first." |
| Draft size in the browser | Warn at 500 KB | The bar shows "This is long; the editor may be slow." The limit is still the server's 1 MB |
| Time | 30 s for the whole ingest | `504 timeout`; nothing saved |

## Pipeline

`server/utils/ingest/text.ts` exports `ingestText(wikiId, { title, markdown, instruction, allowDuplicate }, opts)`, with the same `IngestOptions` as `ingestUrl` and `ingestPdf`, so F6's worker can call it the same way.

| Step | Does | Where |
| --- | --- | --- |
| 1. Validate | zod body: title, markdown string, size caps | `sources/index.post.ts` |
| 2. Clean | Parse with remark (CommonMark + GFM, the same parser Milkdown uses), apply the paste rules to the tree, stringify, `tidy`. Count words | `text.ts`, `shared/paste-rules.ts` |
| 3. Text check | At least 1 word, under 1 MB | `text.ts` |
| 4. Duplicate check | By `content_hash` in `app.source`, unless `allowDuplicate` | `sources.ts` |
| 5. Lease | `await startIngest(…)`, else `409 busy` (or `409 run_active` during an agent run) | `ingest/session.ts` |
| 6. Build | Slug, front matter, `# title`, heading shift, footer | `text.ts`, `ingest/session.ts` |
| 7. Save | One change: `raw/<slug>.md` plus the manifest line, with the `app.source` row in the same transaction as its activity row, through `session.add` | `ingest/session.ts`, `sources.ts` |

There are no blobs, so the *blobs → change → row* order is just *change → row*. Progress steps: `clean`, then F3's `save`.

The server re-cleans even though the client already did. The client is the owner's own browser, but the request is still input, and the rules must hold for F6's worker and any future caller (the browser clipper, F17), which won't run the client transform.

`remark-parse`, `remark-gfm` and `remark-stringify` are already in the tree through Milkdown. F5 adds them as direct dependencies, pinned to the versions Milkdown uses, so client and server parse alike.

### The activity entry

One `source.added` row in `app.wiki_activity`, built with `sourceActivityTitle` and `sourceDetails`:

```json
{
  "kind": "source.added",
  "actor": "ingest",
  "title": "Add source: Pricing notes from the Acme call",
  "details": { "sourceId": "01jdx3k9q2m4", "kind": "text", "path": "raw/pricing-notes-from-the-acme-call.md", "words": 1240 },
  "files": [
    { "path": "raw/pricing-notes-from-the-acme-call.md", "op": "add" },
    { "path": "raw/sources.json", "op": "update" }
  ]
}
```

## The context menu

Built with shadcn-vue's [Context Menu](https://www.shadcn-vue.com/docs/components/context-menu) (reka-ui's `ContextMenu`), added with `npx shadcn-vue@latest add context-menu` to `app/components/ui/context-menu/`, alongside `dropdown-menu`.

```vue
<ContextMenu v-if="node.path === 'raw'">
  <ContextMenuTrigger as-child>
    <FileTreeFolder :path="node.path" :name="node.name">…</FileTreeFolder>
  </ContextMenuTrigger>
  <ContextMenuContent class="w-48">
    <ContextMenuItem @select="emit('new-page')"><FilePlusIcon /> New page</ContextMenuItem>
  </ContextMenuContent>
</ContextMenu>
```

| Target | Menu |
| --- | --- |
| **Sources** folder | **New page** |
| A draft under Sources | **Open**, **Discard draft…** |
| A saved source | Nothing new in F5 (the browser's own menu shows). P1: **Copy path**, **Open original** for URL and PDF sources |
| Anything else | The browser's own menu, unchanged |

- The menu only wraps tree rows that have items, so right-click elsewhere keeps the browser menu (copy, inspect, spell check).
- `TreeNode.vue` emits `new-page` and `discard-draft` up to `w/[slug].vue`, which owns the drafts. The tree component stays presentational.
- Keyboard: the folder row is a focusable `treeitem`, so the context-menu key and Shift+F10 fire `contextmenu` on it and reka opens the menu there, with focus on the first item and Escape returning focus to the row.
- The label is **New page** as asked. In the parent PRD a *page* is a wiki page under `wiki/`; see *Open questions*.

## Drafts

`app/composables/useDrafts.ts`, per wiki, backed by IndexedDB through a new store in `app/utils/storage.ts`, the small IndexedDB wrapper `/reader` already uses for the open PDF and note bundles.

```ts
interface Draft {
  id: string            // 'd_' + 10 random chars; never a repo path
  wikiId: string
  title: string
  markdown: string
  instruction: string
  createdAt: string
  updatedAt: string
}
```

- `list()`, `create()`, `update(id, patch)` (debounced 500 ms, flushed on `beforeunload` and on route change), `remove(id)`.
- Drafts are keyed by wiki id, not slug, so a rename (F2) keeps them. Deleting a wiki deletes its drafts the next time the list page loads.
- The tree shows drafts as `TreeNode`s with `path: 'draft:<id>'` and `draft: true`. The `draft:` prefix can't collide with a repo path, and `select()` routes it to `?draft=` instead of `?file=`.
- If IndexedDB isn't available (private window in some browsers), drafts live in memory and the bar says "Drafts aren't saved in this window."

## Data model

One new migration, `…_source_text.sql`:

```sql
alter table app.source add column content_hash text check (content_hash ~ '^[0-9a-f]{64}$');
create index source_wiki_content_hash on app.source (wiki_id, content_hash) where content_hash is not null;
```

- `content_hash` is set for `kind = 'text'` and null otherwise.
- The sweep that rebuilds missing rows (F3.16) recomputes `content_hash` from the file's body: it strips the front matter, the title heading and the footer, then hashes what's left. The cleanup is deterministic, so the hash matches.
- `SourceSummary` is unchanged. `kind: 'text'` already exists in its union, and `TreeNode.kind` already allows it.

`IngestProgress.step` gets `'clean'`.

## API

| Method and path | Does |
| --- | --- |
| `POST /api/wikis/:id/sources` | The body union gets `{ kind: 'text', title, markdown, instruction?, allowDuplicate? }`. Same JSON and SSE behavior as F3 and F4 |
| `GET /api/wikis/:id/sources?contentHash=<sha256>` | Optional pre-check, like F4's `?original=`. The client can hash the cleaned text with `crypto.subtle` and warn before **Add** |

No new routes. Drafts never reach the server.

### Errors

| Status | `error` | Message and next step shown in the bar |
| --- | --- | --- |
| 400 | `invalid` | Inline on **Title** or **Instruction** |
| 409 | `duplicate` | "Already added on *date* as *path*." **Open** / **Add again** |
| 409 | `busy` | As in F3 |
| 413 | `too_large` | "This text is too long to add as one source (over 1 MB). Split it into parts." |
| 422 | `empty_text` | "There's no text to add. Paste something first." |
| 504 | `timeout` | "Adding this took too long. Try again." |

## Security

The pasted text is someone else's content, often copied from a web page, so it's treated as untrusted like any source.

| Threat | Mitigation |
| --- | --- |
| HTML or script in the paste | Milkdown's schema only builds known nodes from pasted HTML; the server drops every HTML node again before saving; the viewer renders with raw HTML off (parent PRD) |
| `javascript:` or `data:` links | Dropped on paste and on the server; the viewer blocks them too |
| Remote images as trackers | Images are dropped, so opening the source never loads a third-party URL |
| Tracking parameters in links | Removed (see *Paste rules*) |
| Path traversal through the title | The title only becomes a slug through `sourceSlug` (`[a-z0-9-]`); the activity title and front matter escape it |
| Huge paste used to exhaust memory | 1.2 MB body cap checked before parsing; 30 s budget; one ingest per wiki at a time (F3.8) |
| Prompt injection in the text | Stored as is; F6 wraps sources as untrusted data, and F7 reviews the result |
| Drafts on a shared computer | Drafts sit in IndexedDB unencrypted, like any web app's local data. Signing out (F1) clears all drafts on that browser |

## Functional requirements

| ID | Requirement | Priority |
| --- | --- | --- |
| F5.1 | Migration: `content_hash` column and index | P0 |
| F5.2 | `shared/paste-rules.ts`: one set of cleanup rules on the mdast tree, used by the client transform and the server | P0 |
| F5.3 | `ingestText` and the `kind: 'text'` branch of `POST …/sources`: clean, text check, dedup, one change with activity details, row | P0 |
| F5.4 | Source format: front matter, `# title` without a repeated heading, heading shift, footer | P0 |
| F5.5 | shadcn-vue Context Menu added; **New page** on the **Sources** folder; keyboard opening | P0 |
| F5.6 | **Sources** folder always shown, with an empty state | P0 |
| F5.7 | `useDrafts`: IndexedDB per wiki, debounced save, flush on leave, 20-draft cap, in-memory fallback | P0 |
| F5.8 | Drafts in the tree (italic, *Draft* label, top of Sources), `?draft=` routing, **Discard draft…** in the menu, silent discard of empty drafts | P0 |
| F5.9 | Draft view: **Title** with auto-fill, editable `MarkdownEditor` with placeholder and autofocus, **Instruction**, **Add to sources** (and Ctrl/Cmd+Enter), **Discard**, word count, inline errors | P0 |
| F5.10 | On success: draft removed, source opens read-only, source card in the agent panel | P0 |
| F5.11 | **Text** tab in **Add a source** with **New page** (the path on phones and narrow screens) | P0 |
| F5.12 | Duplicate detection by `content_hash`, server-side; `allowDuplicate` snapshots | P0 |
| F5.13 | Viewer header for text sources: *Pasted · Added <date> · <words> words* | P0 |
| F5.14 | Client duplicate pre-check (`?contentHash=`) before **Add** | P1 |
| F5.15 | Optional **From** field (a URL or a short note, e.g. "Email from Ana, Nov 20"), written as `from` in the front matter, shown in the viewer header | P1 |
| F5.16 | Pasted images saved to the blob store as source assets, like F3's images | P1 |
| F5.17 | Context menu on saved sources: **Copy path**, **Open original** | P1 |
| F5.18 | Drafts cleared on sign-out (F1) | P1 |

## Client

| Path | Purpose |
| --- | --- |
| `app/components/ui/context-menu/` | shadcn-vue Context Menu (generated) |
| `app/components/wiki/TreeNode.vue` | Context menu on **Sources** and on drafts; draft styling; emits `new-page`, `discard-draft` |
| `app/composables/useDrafts.ts` | Drafts in IndexedDB |
| `app/components/wiki/DraftEditor.vue` | Title, editor, instruction, **Add to sources**, **Discard**, errors |
| `app/components/MarkdownEditor.vue` | `placeholder`, `autofocus`, `paste` event, paste transform |
| `app/components/agent/AddSource.vue` | **Text** tab |
| `app/composables/useSources.ts` | `add()` takes the `text` kind; progress step `clean` |
| `app/components/agent/SourceCard.vue` | "Pasted · words" for text sources |
| `app/pages/w/[slug].vue` | Drafts in the tree, `?draft=` routing, draft view in the reader, Sources always present |

At 375 px the tree sits above the reader. **New page** from the **Text** tab or a long-press menu (where the browser supports it) opens the draft, and the page scrolls to the editor.

## Acceptance criteria

1. Right-clicking **Sources** opens a menu with **New page**. Right-clicking a wiki page or empty space shows the browser's own menu. With **Sources** focused, Shift+F10 opens the same menu, and Escape returns focus to the row.
2. **New page** adds an *Untitled* draft at the top of **Sources**, selects it, sets `?draft=<id>` and puts the cursor in the editor. Nothing changes in the wiki: its file tree and activity log are the same before and after.
3. Pasting a fixture HTML clipboard (headings, nested lists, a table, a code block, links with `utm_source`, a `javascript:` link, an `<img>` with alt text, a `<script>`, inline styles) shows formatted text in the draft. After **Add to sources**, the saved body matches its golden file: GFM table, no HTML, no `utm_` parameters, the `javascript:` link as plain text, `*[Image: …]*`, no script text.
4. Pasting plain markdown text keeps it byte for byte after `tidy`, apart from the title heading and the heading shift.
5. An empty **Title** fills from the first heading of the paste.
6. Adding creates one `source.added` activity entry titled `Add source: <title>`, whose files are `raw/<slug>.md` (add) and `raw/sources.json` (update, one new line) and nothing else. The blob store is unchanged. The draft is gone from IndexedDB and the tree, and the source opens read-only.
7. Reloading the page with an unsaved draft brings it back with its title, text and instruction. Switching to another file and back keeps it. An empty draft left for another file disappears.
8. **Discard draft…** on a draft with text asks first, and after confirming the draft is gone from the tree and IndexedDB.
9. Adding the same text twice (even with another title) returns `409 duplicate` with **Open** and **Add again**; **Add again** creates `<slug>-2.md` with `snapshot_of` set.
10. A paste that cleans down to nothing returns `422 empty_text`; a 1.1 MB paste returns `413 too_large`. Neither leaves a change or a row, and the draft is still there.
11. A direct `POST` with a raw `<iframe>`, a `data:` image and a `javascript:` link in `markdown` saves none of them.
12. In a new wiki with no sources, **Sources** is in the tree with *No sources yet*, and **New page** works from it.
13. On a 375 px screen, **Add source → Text → New page** opens a draft, and the whole flow works without right-click.
14. F3's and F4's unit, golden and integration tests pass unchanged.
15. `POST …/sources` with `kind: 'text'` returns `401` without a session and `404` for a wiki id the owner doesn't have.
16. The context menu, draft view and **Text** tab pass axe with no serious violations; progress and errors are announced through a live region.

## Test plan

- **Unit (Vitest):** paste rules on mdast fixtures (each row of the table); title auto-fill; title-heading de-duplication; heading shift; content hash stability across title and date changes; slug fallback `pasted-<date>`.
- **Golden files:** `test/fixtures/ingest/text/` with clipboard HTML captured from Chrome for a news article, a Google Doc, a Notion page, a Word document, a Gmail message and a GitHub README, plus plain-text and markdown cases. Each has its expected saved markdown. The client transform is tested on the same inputs and must give the same body as the server (criterion 3's "what you see is what's saved"). `npm run test:golden` rewrites them.
- **Component (Vitest + `@vue/test-utils`):** `useDrafts` with `fake-indexeddb` (create, debounce, flush, cap, fallback); `TreeNode` menu items per node type.
- **Integration (local Supabase, temp data dirs):** criteria 6, 9–11, 14, 15 through the API, checking the wiki folder and the activity log.
- **Browser check (preview, before merging):** criteria 1, 2, 5, 7, 8, 12, 13 in the dev server, including a real paste from each golden source app.

## Rollout

1. Migration.
2. `shared/paste-rules.ts` and `ingestText` with unit and golden tests.
3. API branch and integration tests.
4. Context Menu component, **Sources** always shown, **New page** on the folder.
5. `useDrafts`, drafts in the tree, draft view with the editable editor.
6. **Text** tab, source card and viewer header.
7. Browser check, README section. Nothing new in `.env.example`.
8. P1: **From** field, duplicate pre-check, pasted images, more menu items.

Estimate: 2–3 days for P0. About a day is paste rules and golden files across real clipboards, a day is drafts and the tree, and the server branch is half a day thanks to `ingest/session.ts`.

## Related changes outside F5

| Change | Where | Why |
| --- | --- | --- |
| F3's `extraction_empty` and F4's `no_text_layer` messages get a **Paste the text** button that runs **New page** with the instruction carried over | F3, F4 client | Those errors already say "paste the text instead" |
| The agent panel's "Pasted text and the agent run come next (F5–F6)" line becomes "The agent run comes next (F6)" | `w/[slug].vue` | F5 is done |
| F9's **New page** on the `wiki` folder reuses this context menu and the editable editor, but saves a `page.edited` change by the owner, not `raw/` | F9 | One menu, one editor |
| The activity view (Wiki Storage S.12) shows text sources with `kind: "text"` in `details` | Storage S.12 | Same shape as F3 and F4 |

## Risks

| Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- |
| Clipboard HTML from some apps (Word, Google Docs) converts badly: stray spans, lost lists, tables as paragraphs | Medium | Medium | Golden files from each app; the owner sees the result and fixes it before adding; paste-rule tweaks are cheap |
| Client and server cleanup drift apart, so what's saved differs from what was shown | Medium | Medium | One shared module and one set of golden inputs for both |
| Owner pastes whole pages with nav and comments, and the agent cites boilerplate | Medium | Low | The owner can cut before adding; F6's instruction; P2 idea: an optional **Clean up** button using F3's extractor on the pasted HTML |
| Draft lost when browser data is cleared | Low | Low | Drafts are short-lived by design; the bar says where they're saved |
| ProseMirror slows down on very long pastes (several hundred KB) | Medium | Low | Warning at 500 KB; long documents are usually PDFs (F4) or URLs (F3) |
| "New page" is read as a wiki page | Medium | Low | The draft says *New source* in its header and *Add to sources* on its button; see *Open questions* |

## Open questions

- [ ] **Label.** **New page** (as asked) or **New source** / **Paste text**? *Page* means a wiki page everywhere else in the parent PRD, and F9 will add **New page** to the `wiki` folder. Recommended: **New source** on **Sources**, keep **New page** for F9 on `wiki`.
- [ ] **Drafts in the browser or on the server?** Recommended: browser (IndexedDB). It keeps the wiki and the database clean and needs no new routes. A server-side `app.source_draft` table would sync across devices, at the cost of a table, three routes and a sweep.
- [ ] **Editable after adding?** Recommended: no, sources stay immutable and a fix is a snapshot. The alternative, allowing edits to text sources only, would make `raw/` mutable for one kind and break F11's citation anchors.
- [ ] **Instruction on the draft or at Add time?** Recommended: on the draft (saved with it), so a long paste session doesn't lose it.
- [ ] **Short pastes.** Should there be a minimum (say 20 words) to keep the tree free of one-line sources? Recommended: no minimum beyond 1 word; a quote or a definition can be a real source.
