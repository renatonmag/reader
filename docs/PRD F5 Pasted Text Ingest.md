# PRD: F5 Ingest from Pasted Text

Nov 26, 2026 · @Renato Magalhães · Parent: [PRD LLM Wiki Agent](./PRD%20LLM%20Wiki%20Agent.md) · Depends on: [F3 URL Ingest](./PRD%20F3%20URL%20Ingest.md), [F4 PDF Ingest](./PRD%20F4%20PDF%20Ingest.md), [Wiki Storage Without Git](./PRD%20Wiki%20Storage%20Without%20Git.md) · Priority: P0

## Overview

F5 is the third way a source gets into a wiki, and the one that always works. When a page needs a login, a PDF is a scan, or the text is in an email, a chat or a notes app, the owner pastes it.

The owner right-clicks **Sources** in the page tree and picks **New page**. The server creates the file in the wiki folder right away (`raw/<slug>.md`, plus its line in `raw/sources.json`), and it opens in the reader as an editable Milkdown editor, the same one the `/reader` prototype uses for notes. The owner pastes text, rich or plain, and tidies it. **There is no draft step and no Add button.** Every edit is saved straight to the file on disk, 400 ms after the owner stops typing.

F5 reuses what F3 and F4 built: the manifest, the `app.source` table, the source format, `ingest/session.ts`, the `POST …/sources` route. What's new is the context menu on the tree, a save route that rewrites a text source in place, the editable editor in the workspace, server-side cleanup of pasted markdown, and three narrow changes to the storage rules so text sources can be edited (see *Storage rule changes*).

F5 is built on the storage from [Wiki Storage Without Git](./PRD%20Wiki%20Storage%20Without%20Git.md): wikis are plain folders written through the wiki library, every write is a *change* through `change()`, and there is no git.

Like F3 and F4, F5 stops at the source. The agent run is F6, and review is F7.

**Where F5 sits in the core loop**

| Step (parent PRD, *Ingest a source*) | Feature |
| --- | --- |
| 1. Paste text, optional instruction | **F5** (F3: URL, F4: PDF) |
| 2. Convert to markdown, store in `raw/` | **F5**, saved as the owner types |
| 3. Agent run streams plan and page writes | F6 |
| 4–5. Changeset review, accept or reject | F7 |

### Storage

| What | Lives in | Path or key |
| --- | --- | --- |
| The text, from the first keystroke on | The wiki folder | `raw/<slug>.md` |
| Manifest line, written when the page is created | The wiki folder | `raw/sources.json` (`kind: "text"`, no `hash`) |
| Listing, title, revision, run input | Postgres `app.source` | Rebuilt from the manifest and front matter if lost |
| Activity | Postgres `app.wiki_activity` | One `source.added`, then `source.edited` rows merged per editing session |

- **The file is the only copy.** Nothing waits in the browser, IndexedDB or a draft table. What's on screen is on disk at most 400 ms later (2 s while typing without a pause, see *Saving*).
- **Nothing in the blob store.** There's no original file: the markdown *is* the source.
- **Text sources are editable; URL and PDF sources stay immutable.** A text source is written by the owner, so there's no original to stay faithful to. URL and PDF sources keep F3's and F4's add-only rule.

## Goals and non-goals

**Goals**

1. From a right-click on **Sources** to an open, empty, saved page in under 1 s.
2. Every edit is on disk within 400 ms of the last keystroke, and within 2 s during continuous typing. Closing the tab, reloading or switching files never loses more than what was typed in the last 400 ms, and the owner is warned when something is still unsaved.
3. Pasting from a web page, Google Docs, Notion, Word or an email keeps headings, paragraphs, lists, links, emphasis, code and tables as markdown. Pasting plain text or markdown keeps it as is.
4. The file on disk is clean markdown with no raw HTML, no tracking or `javascript:` links, and no images pointing at other sites.
5. Saving stays cheap: a save is one small change of one file, and the activity log gets one row per editing session, not one per save.
6. Every step works by keyboard and on a phone, where there's no right-click.

**Non-goals**

- Editing URL and PDF sources. They stay add-only.
- Creating wiki pages (`wiki/…`) from the tree. That's F9's **New page** on the `wiki` folder. F9 reuses this menu, editor and save loop with the `page.edited` change.
- Images. Pasted images are dropped and replaced with a short note (see *Paste rules*). Saving them to the blob store is P1.
- Undo history across reloads, version history of a text source, or restoring an earlier save. The activity log says when it changed, not what it said.
- Collaborative editing. One owner; a second tab is handled as a conflict (see *Saving*).
- Importing `.md`, `.txt` or `.docx` files (F16, F25).

## User stories

| # | As the owner I want to… | So that… |
| --- | --- | --- |
| U1 | right-click **Sources** and pick **New page** | adding pasted text is where I already look for sources |
| U2 | paste a rich page and see it formatted, not as HTML soup | I can check it came through |
| U3 | edit the pasted text (cut the nav, the comments, the ads) and have it saved as I go | the agent only reads what matters, and I never press Save |
| U4 | have the first heading become the title | the tree shows something I recognize |
| U5 | close the tab or click elsewhere at any time | nothing I typed is lost |
| U6 | delete a page I created by mistake | the tree doesn't fill with empty sources |
| U7 | leave an optional instruction ("only the pricing section matters") | the agent run (F6) knows what I care about |
| U8 | do all of this on my phone | I can save a source from wherever I read it |

## Key flows

**Create a page**

1. The owner right-clicks the **Sources** folder in the tree (or focuses it and presses the context-menu key or Shift+F10). A context menu opens with **New page** (`FilePlusIcon`).
2. **New page** sends `POST /api/wikis/:id/sources { kind: 'text' }`. The server creates `raw/<slug>.md` with front matter and an empty body, appends its manifest line, inserts the `app.source` row and a `source.added` activity row, all as one change, and answers with the source.
3. The tree refreshes with the new source at the top of **Sources** (as *Untitled*), selects it, and the reader opens it in the editable editor with the cursor on an empty first heading whose placeholder is *Untitled*. Below it the placeholder says *Paste or type the text of your source.* The URL is `/w/<slug>?file=raw/<slug>.md`, like any file.

**Paste and edit**

4. The owner pastes. Milkdown's clipboard plugin turns HTML on the clipboard into markdown nodes; plain text that looks like markdown is parsed as markdown; anything else becomes paragraphs. The paste transform applies the *Paste rules*.
5. If the first heading is still empty when the owner pastes, it's filled from the paste's first heading, else from its first line (cut to 120 characters).
6. The owner edits freely. Each change starts the save timer (see *Saving*). The reader bar shows the state: *Saving…*, *Saved*, or *Not saved: <reason>* with **Retry**, next to the word count.
7. The tree label follows the title as it's saved. The file's path doesn't change (see *Slug*).

**Leave and come back**

- Selecting another file, using the browser's back button or closing the wiki flushes the pending save first. Closing the tab with a save still pending, or a save that failed, shows the browser's *Leave site?* prompt, and the flush is sent with `fetch(…, { keepalive: true })`.
- Coming back later opens the same file, editable, exactly as it was saved. There's nothing to "add".

**Delete a mistake**

- Right-clicking a text source gives **Delete…**. An empty source (no words beyond the title) is deleted without asking; one with text asks first: "Delete *Pricing notes*? Its text will be removed from this wiki." Deleting removes the file and its manifest line in one change (`source.deleted`).
- An empty text source that the owner leaves (selects another file) with nothing typed is deleted automatically, so stray **New page** clicks don't leave *Untitled* entries behind.

**Without right-click**

- **Add a source** gets its third tab, **Text**, as F4 planned. It holds a short line and a **New page** button that does steps 2–3. This is the path on phones (iOS Safari fires no `contextmenu` on long-press) and in the **Add source** dialog on narrow screens.
- The **Sources** folder always shows, even in a wiki with no sources yet, with an empty state (*No sources yet*). Today it only appears once `raw/` exists, which would leave nothing to right-click in a new wiki.

**Same text twice**

There's no blocking duplicate check, since there's no Add step to block. When a save's cleaned body has the same hash as another source in the wiki, the bar shows a notice: "The same text is already in *Attention notes*." with **Open** and **Delete this one**. The owner can ignore it.

## Saving

The client owns timing; the server owns what's written.

| Rule | Value |
| --- | --- |
| Debounce | 400 ms after the last change to the doc or the instruction |
| Max wait | 2 s: during continuous typing a save goes out at least every 2 s |
| In flight | One save per source at a time. Edits made during a save go into the next one, sent as soon as the current one returns |
| What's sent | The whole body as markdown (Milkdown's serializer), the instruction, and the `revision` the client last saw |
| Flush | Immediately on file switch, route change, `visibilitychange` to hidden, and `beforeunload` (with `keepalive`) |
| Retry | `409 busy` and network errors: retry after 1 s, 2 s, 4 s, up to 30 s apart, keeping the latest text. *Saving…* stays on until it lands |
| Run active | `409 run_active`: the editor goes read-only with *The agent is reading this wiki; your edits will save when it's done*, keeps the unsaved text in memory, and retries every 5 s |
| Conflict | `409 conflict` (the file's revision moved, e.g. another tab): the editor stops saving and shows *This page changed in another tab.* with **Reload** (loses this tab's unsaved text) and **Overwrite** (saves this tab's text over it) |

**Why not save on every keystroke:** each save is a lease, a journal write with fsync, a rename and a Postgres transaction. That's 10–30 ms and cheap, but 400 ms batches a burst of typing into one write, and the 2 s max wait bounds what a crash can lose.

**Why the whole body and not a diff:** sources are capped at 1 MB, most are far smaller, and a full write keeps the server simple (clean, hash, write) with no patch format to get wrong. A 1 MB body every 2 s is fine on localhost and on the VPS.

**What the server does on a save** (`PUT /api/wikis/:id/sources/:sourceId/text`):

| Step | Does | Where |
| --- | --- | --- |
| 1. Validate | zod body: `markdown` (≤ 1.2 MB), `instruction?` (≤ 500), `revision` (integer) | route |
| 2. Find | The row must be this wiki's and `kind = 'text'`; else `404` (and `422 not_editable` for URL and PDF sources) | `sources.ts` |
| 3. Clean | Parse with remark (CommonMark + GFM), apply the paste rules, stringify, `tidy`. Title from the first heading. Count words, hash the body | `ingest/text.ts`, `shared/paste-rules.ts` |
| 4. Unchanged? | Same hash, title and instruction as the saved file → answer `200` with the current revision, write nothing | `ingest/text.ts` |
| 5. Lease | `wiki.lock({ kind: 'edit', id: sourceId })`; `409 busy` or `409 run_active` if held | wiki library |
| 6. Revision | `revision` must equal the row's; else `409 conflict` with the current revision and `updatedAt` | `sources.ts` |
| 7. Save | One `source.edited` change: put `raw/<slug>.md` (front matter rewritten with the new title, `updated_at`, `word_count`); put `raw/sources.json` only if the title changed. `inTx` bumps the row's `revision`, `title`, `word_count`, `content_hash`, `instruction`, `updated_at`. Activity merged (see *Activity*) | wiki library, `sources.ts` |
| 8. Answer | `{ revision, title, wordCount, savedAt, sameAs? }` | route |

The server re-cleans even though the client's paste transform already did. The request is still input, and the rules must hold for any caller. If the cleaned body differs from what was sent (rare, since both use the same rules), the answer says `cleaned: true` and the client replaces the doc on the next idle moment (no pending edits, editor not focused), so the cursor never jumps mid-sentence.

## The editor

The workspace reuses `app/components/MarkdownEditor.vue`, the one `/reader` mounts for editable notes: Milkdown core with CommonMark, GFM, history, clipboard and listener, styled by `.md-editor`. Today the workspace mounts it with `readonly`. A text source mounts it without, and listens to `change`, exactly as `/reader` does:

```vue
<MarkdownEditor
  :key="`${wiki.id}:${file.path}`"
  class="note"
  :markdown="page.body"
  :readonly="!editable"
  placeholder="Paste or type the text of your source."
  @change="saver.change($event)"
/>
```

`editable` is true when the open file is a source with `kind: 'text'` and no run holds the lease. `saver` is `useTextSourceSave(wikiId, source)`, the composable that does debounce, max wait, in-flight serializing, flush and retry.

Changes to the component:

| Change | Why |
| --- | --- |
| `placeholder` prop, and a placeholder on an empty first heading (*Untitled*) | The empty page explains itself |
| `autofocus` prop | The cursor is in the title after **New page** |
| A paste transform (see *Paste rules*) and a `paste` event | Keeps what the server would keep; fills an empty title |
| `setMarkdown(md)` method, used only when idle | Applies the server's cleaned text without moving the cursor while typing |
| `readonly` still read at mount; a change remounts by key | Switching to read-only during a run remounts with the current unsaved text, so nothing is lost |

The front matter is not in the editor. The page already splits it off and shows it as properties above the note; the server writes it on every save. The body the owner edits starts with the `# title` heading.

## Paste rules

The client transform and the server cleanup apply the same rules, from one module in `shared/`, so what the owner sees is what's on disk.

| Pasted | Becomes |
| --- | --- |
| Headings, paragraphs, lists, task lists, quotes, code, tables, emphasis, strike, line breaks | Kept as markdown (CommonMark + GFM) |
| Links with `http:`, `https:`, `mailto:` or a `#anchor` | Kept; tracking parameters (`utm_*`, `fbclid`, `gclid`, `mc_eid`) removed |
| Links with other schemes (`javascript:`, `data:`, `file:`, `vbscript:`) | Text kept, link dropped |
| Images (remote URL or `data:`) | Dropped, replaced by `*[Image: <alt>]*` when there's alt text, else nothing |
| Raw HTML (inline or block) | Dropped; its text content is kept |
| Front matter at the top of the paste (`---` … `---`) | Kept as a fenced `yaml` code block, so it can't clash with the file's own front matter |
| Runs of blank lines, trailing spaces, non-breaking spaces, zero-width characters | Tidied by F3's `tidy` |
| Smart quotes, emoji, any Unicode text | Kept |

Web pages pasted from the browser bring nav, footers and share buttons along. F5 doesn't guess what to cut, because the owner can see it and delete it.

## The source format

### Source markdown (`raw/<slug>.md`, in the wiki folder)

**Slug.** Picked once, at **New page**, and never changed: `text-<yyyy-mm-dd>`, with `-2`, `-3` on collision (`sourceSlug`'s suffix rule). The title isn't known yet when the file is created, and renaming the file on every title edit would break the open URL, the tree selection and, later, citations (F11). The tree shows the title, so the path is rarely seen. Renaming the file is P1 (see *Open questions*).

**Title.** The text of the first `#` heading, trimmed, 1–200 characters, control characters removed. No heading → the first line of text (cut to 120 characters). Empty page → *Untitled*.

**Front matter** (rewritten by the server on every save)

```yaml
---
source_id: 01jdx3k9q2m4
kind: text
title: "Pricing notes from the Acme call"
added_at: 2026-11-26T14:02:11Z
updated_at: 2026-11-26T14:09:47Z
word_count: 1240
snapshot_of: null
---
```

No `url`, `filename` or `pages`. P1 adds an optional `from` field (see *Functional requirements*).

**Body.** Exactly what the editor holds, after the paste rules and `tidy`. It starts with the `# title` heading the owner typed. There's no footer, because it would show up in the editor and be edited away; `added_at` and `updated_at` carry the dates.

### The manifest line

Written at **New page**:

```json
{"id":"01jdx3k9q2m4","kind":"text","path":"raw/text-2026-11-26.md","title":"Untitled","assets":[],"added":"2026-11-26"}
```

The schema covers it unchanged. When a save changes the title, the line's `title` is updated in place (see *Storage rule changes*), so the manifest, the front matter and the row always agree. Nothing else in the line ever changes.

### Limits

| Limit | Value | When exceeded |
| --- | --- | --- |
| Request body | 1.2 MB | `413 too_large` before parsing |
| Markdown after cleanup | 1 MB (F3's cap) | `413 too_large`; the bar says "This page is over 1 MB and isn't being saved. Cut some text or split it into two pages." The text stays in the editor |
| Title | 200 characters | Cut, not refused |
| Instruction | 500 characters (F3) | `400`, inline |
| Text sources per wiki | No cap | Empty ones are deleted on leave |
| Editor size | Warn at 500 KB | The bar shows "This is long; the editor may be slow." |
| Save time | 5 s per save | `504 timeout`; retried like `busy` |

## Storage rule changes

The storage PRD makes `raw/<slug>.md` add-only, `raw/sources.json` append-only, and writes one activity row per change. F5 needs three narrow exceptions, all keyed on the manifest entry's `kind: "text"`. URL and PDF sources keep the current rules.

| Rule | Today | With F5 |
| --- | --- | --- |
| `raw/<slug>.md`, actor `owner` | No | Replace, if the manifest entry for that path has `kind: "text"`. Delete, together with its manifest line, same condition |
| `raw/sources.json` | Append-only (`assertAppendOnly`) | Append-only, except: the `title` of a `kind: "text"` entry may change, and a `kind: "text"` entry may be removed when its file is deleted in the same change. Every other field of every entry, and every non-text entry, must be byte-identical |
| Activity kinds | `source.added`, `run.applied`, `page.edited`, … | Adds `source.edited` and `source.deleted` (migration on the `kind` check) |
| One row per change | Always | `ChangeOptions.mergeInto`: a `source.edited` change updates the latest activity row instead of inserting one, when that row is a `source.edited` for the same source, less than 10 minutes old, and nothing else has been logged on the wiki since. The row's `at` moves forward and `details.saves` counts up |

These live in `rules.ts` (`checkTextSourceEdit`) and `activity.ts`. The rule check reads the current manifest, as `change()` already does for the append-only check, so there's no extra I/O.

**Why merge activity rows:** at one save every 2 s, an hour of editing is 1,800 changes. The log is for *what happened*, and "Edited *Pricing notes* (14:02–14:31, 212 saves)" says it. The journal and the file write still happen per save, so crash safety is unchanged.

**F6 and edits.** A run holds the lease, so a text source can't change while the agent reads it. Edits after a run are allowed. The row keeps `content_hash`, and F6 records the hash it ingested, so F6 can show *Changed since the agent read it* and offer to re-ingest. That's F6's to build; F5 only keeps the hash current.

## Activity entries

```json
{ "kind": "source.added", "actor": "owner", "title": "Add source: Untitled",
  "details": { "sourceId": "01jdx3k9q2m4", "kind": "text", "path": "raw/text-2026-11-26.md" },
  "files": [{ "path": "raw/text-2026-11-26.md", "op": "add" }, { "path": "raw/sources.json", "op": "update" }] }

{ "kind": "source.edited", "actor": "owner", "title": "Edit source: Pricing notes from the Acme call",
  "details": { "sourceId": "01jdx3k9q2m4", "words": 1240, "saves": 212, "since": "2026-11-26T14:02:11Z" },
  "files": [{ "path": "raw/text-2026-11-26.md", "op": "update" }] }
```

A merged row's `title` follows the latest title. `files` gains `raw/sources.json` if any save in the session changed the title.

An automatic delete of an empty, never-edited page removes its `source.added` row instead of logging a `source.deleted`, so a stray click leaves no trace.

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
| A text source | **Open**, **Delete…** |
| A URL or PDF source | Nothing new in F5 (the browser's own menu shows). P1: **Copy path**, **Open original** |
| Anything else | The browser's own menu, unchanged |

- The menu only wraps tree rows that have items, so right-click elsewhere keeps the browser menu (copy, inspect, spell check).
- `TreeNode.vue` emits `new-page` and `delete-source` up to `w/[slug].vue`. The tree component stays presentational.
- **New page** is disabled, with *The agent is updating this wiki*, while a run holds the lease.
- Keyboard: the folder row is a focusable `treeitem`, so the context-menu key and Shift+F10 fire `contextmenu` on it and reka opens the menu there, with focus on the first item and Escape returning focus to the row.
- The label is **New page** as asked. In the parent PRD a *page* is a wiki page under `wiki/`; see *Open questions*.

## Data model

One new migration, `…_source_text.sql`:

```sql
alter table app.source
  add column content_hash text check (content_hash ~ '^[0-9a-f]{64}$'),
  add column revision integer not null default 1 check (revision > 0),
  add column updated_at timestamptz;
create index source_wiki_content_hash on app.source (wiki_id, content_hash) where content_hash is not null;

alter table app.wiki_activity drop constraint wiki_activity_kind_check;
alter table app.wiki_activity add constraint wiki_activity_kind_check check (kind in (
  'wiki.created', 'wiki.renamed', 'wiki.deleted', 'wiki.restored',
  'source.added', 'source.edited', 'source.deleted', 'run.applied', 'run.discarded', 'page.edited'));
```

- `content_hash`, `revision` and `updated_at` are kept current for `kind = 'text'`. URL and PDF rows keep `revision = 1` and null `updated_at`.
- `instruction` already exists on the row and is now editable for text sources.
- The sweep that rebuilds missing rows (F3.16) reads `title`, `word_count` and `updated_at` from the front matter and recomputes `content_hash` from the body. A rebuilt row starts at `revision = 1`; an open tab then gets `409 conflict` on its next save and offers **Reload**.
- `SourceSummary` gets `updatedAt: string | null` and `revision: number`. `kind: 'text'` already exists in its union, and `TreeNode.kind` already allows it.

## API

| Method and path | Does |
| --- | --- |
| `POST /api/wikis/:id/sources` | The body union gets `{ kind: 'text', instruction? }`. Creates the empty page as one `source.added` change. JSON only; `201` with the source |
| `PUT /api/wikis/:id/sources/:sourceId/text` | Saves a text source: `{ markdown, instruction?, revision }` → `200 { revision, title, wordCount, savedAt, cleaned?, sameAs? }` |
| `DELETE /api/wikis/:id/sources/:sourceId` | Deletes a text source and its manifest line as one change. `422 not_editable` for URL and PDF sources |

`sameAs` is `{ sourceId, path, title }` when another source in the wiki has the same `content_hash`.

### Errors

| Status | `error` | What the bar shows |
| --- | --- | --- |
| 400 | `invalid` | Inline on **Instruction** |
| 404 | `not_found` | "This page was deleted." The editor goes read-only |
| 409 | `busy` | *Saving…* (retried quietly) |
| 409 | `run_active` | "The agent is reading this wiki; your edits will save when it's done." |
| 409 | `conflict` | "This page changed in another tab." **Reload** / **Overwrite** |
| 413 | `too_large` | "This page is over 1 MB and isn't being saved. Cut some text or split it into two pages." |
| 422 | `not_editable` | Never shown: the client only edits text sources |
| 504 | `timeout` | *Saving…* (retried) |

## Security

The pasted text is someone else's content, often copied from a web page, so it's treated as untrusted like any source.

| Threat | Mitigation |
| --- | --- |
| HTML or script in the paste | Milkdown's schema only builds known nodes from pasted HTML; the server drops every HTML node again on every save; the viewer renders with raw HTML off (parent PRD) |
| `javascript:` or `data:` links | Dropped on paste and on the server; the viewer blocks them too |
| Remote images as trackers | Images are dropped, so opening the source never loads a third-party URL |
| Tracking parameters in links | Removed (see *Paste rules*) |
| Editing a URL or PDF source through the save route | The route and the storage rule both require `kind: "text"`; the rule reads the manifest, not the request |
| Rewriting other manifest lines through a title change | `checkTextSourceEdit` compares every other entry byte for byte, and only `title` of the edited entry may change |
| Path traversal | The path is fixed at creation from `sourceSlug` (`[a-z0-9-]`); saves address the source by id, never by path |
| Save flood (a stuck client, a script) | One lease per wiki; 1.2 MB body cap; unchanged saves write nothing; behind F1's session |
| Prompt injection in the text | Stored as is; F6 wraps sources as untrusted data, and F7 reviews the result |

## Functional requirements

| ID | Requirement | Priority |
| --- | --- | --- |
| F5.1 | Migration: `content_hash`, `revision`, `updated_at`; activity kinds `source.edited`, `source.deleted` | P0 |
| F5.2 | Storage rules: owner may replace and delete `kind: "text"` sources; manifest title edit and text-entry removal; everything else unchanged | P0 |
| F5.3 | Activity merging for `source.edited` (`mergeInto`), and removal of the `source.added` row on auto-delete of an empty page | P0 |
| F5.4 | `shared/paste-rules.ts`: one set of cleanup rules on the mdast tree, used by the client transform and the server | P0 |
| F5.5 | `POST …/sources { kind: 'text' }`: creates the empty page, manifest line, row and `source.added` in one change | P0 |
| F5.6 | `PUT …/sources/:id/text`: clean, title, hash, unchanged short-circuit, edit lease, revision check, one change, row update | P0 |
| F5.7 | `DELETE …/sources/:id` for text sources | P0 |
| F5.8 | shadcn-vue Context Menu added; **New page** on **Sources**; **Open** and **Delete…** on text sources; keyboard opening | P0 |
| F5.9 | **Sources** folder always shown, with an empty state | P0 |
| F5.10 | `useTextSourceSave`: 400 ms debounce, 2 s max wait, one in flight, flush on leave with `keepalive`, retry with backoff, `beforeunload` prompt while unsaved | P0 |
| F5.11 | Editable `MarkdownEditor` for text sources: placeholder, empty-title placeholder, autofocus, paste transform, title auto-fill, idle `setMarkdown`; save state and word count in the bar | P0 |
| F5.12 | `run_active` read-only mode and `conflict` **Reload** / **Overwrite** | P0 |
| F5.13 | Auto-delete of an empty page on leave | P0 |
| F5.14 | **Text** tab in **Add a source** with **New page** (the path on phones and narrow screens) | P0 |
| F5.15 | Instruction field on text sources, saved with the text | P0 |
| F5.16 | Same-text notice from `sameAs` | P1 |
| F5.17 | Optional **From** field (a URL or a short note, e.g. "Email from Ana, Nov 20"), written as `from` in the front matter | P1 |
| F5.18 | **Rename file** to match the title (only while no run has read the source) | P1 |
| F5.19 | Pasted images saved to the blob store as source assets, like F3's images | P1 |
| F5.20 | Context menu on URL and PDF sources: **Copy path**, **Open original** | P1 |

## Client

| Path | Purpose |
| --- | --- |
| `app/components/ui/context-menu/` | shadcn-vue Context Menu (generated) |
| `app/components/wiki/TreeNode.vue` | Context menu on **Sources** and on text sources; emits `new-page`, `delete-source` |
| `app/composables/useTextSourceSave.ts` | Debounce, max wait, in-flight queue, flush, retry, save state |
| `app/components/MarkdownEditor.vue` | `placeholder`, `autofocus`, paste transform, `paste` event, `setMarkdown` |
| `app/components/agent/AddSource.vue` | **Text** tab |
| `app/composables/useSources.ts` | `createText()`, `remove()`; title and word count updates from saves |
| `app/components/agent/SourceCard.vue` | "Pasted · words" for text sources |
| `app/pages/w/[slug].vue` | Editable reader for text sources, save state in the bar, instruction field, flush on file switch, Sources always present |

At 375 px the tree sits above the reader. **New page** from the **Text** tab or a long-press menu (where the browser supports it) opens the page, and the view scrolls to the editor.

## Acceptance criteria

1. Right-clicking **Sources** opens a menu with **New page**. Right-clicking a wiki page or empty space shows the browser's own menu. With **Sources** focused, Shift+F10 opens the same menu, and Escape returns focus to the row.
2. **New page** creates `raw/text-<date>.md` on disk with the front matter above and an empty body, adds one line to `raw/sources.json`, one `app.source` row and one `source.added` activity row. The tree shows *Untitled* at the top of Sources, selected, with the cursor in the title.
3. Typing a sentence and stopping: the file on disk has the sentence within 400 ms (measured: read the file 500 ms after the last keystroke). Typing without pause for 10 s: the file is updated at least every 2 s.
4. Ten minutes of editing with 300 saves leaves exactly one `source.edited` activity row for that source, with `details.saves = 300`.
5. Pasting a fixture HTML clipboard (headings, nested lists, a table, a code block, links with `utm_source`, a `javascript:` link, an `<img>` with alt text, a `<script>`, inline styles) shows formatted text in the editor, and the body on disk matches its golden file: GFM table, no HTML, no `utm_` parameters, the `javascript:` link as plain text, `*[Image: …]*`, no script text.
6. Pasting plain markdown text keeps it byte for byte after `tidy`.
7. Pasting into a page with an empty title fills the title from the paste's first heading. Changing the title updates the front matter, the manifest line's `title`, the row and the tree label, and nothing else in the manifest.
8. Typing and switching files before 400 ms: the file on disk has the text. Typing and closing the tab before 400 ms: the browser asks before leaving, and the `keepalive` flush lands.
9. While a run holds the lease, the editor is read-only with the agent message, edits made just before it are kept in memory and saved when the lease frees.
10. Two tabs editing the same page: the second tab's save after the first's gets `409 conflict` and shows **Reload** / **Overwrite**; neither overwrites the other silently.
11. A save with unchanged text writes nothing: the file's mtime and the activity row are unchanged.
12. **Delete…** on a page with text asks, then removes the file and its manifest line in one `source.deleted` change. A **New page** left empty disappears from disk, manifest, rows and activity when another file is selected.
13. `PUT …/text` and `DELETE` on a URL or PDF source return `422 not_editable` and change nothing. A crafted change that edits another entry's manifest line or a URL source's file fails the storage rule with `422 rule`.
14. A direct `PUT` with a raw `<iframe>`, a `data:` image and a `javascript:` link in `markdown` saves none of them.
15. A save over 1 MB returns `413 too_large`, writes nothing, and the editor keeps the text and says it isn't saved.
16. In a new wiki with no sources, **Sources** is in the tree with *No sources yet*, and **New page** works from it.
17. On a 375 px screen, **Add source → Text → New page** opens an editable page, and the whole flow works without right-click.
18. F3's and F4's unit, golden and integration tests pass unchanged, and URL and PDF sources are still add-only.
19. The new routes return `401` without a session and `404` for a wiki id the owner doesn't have.
20. The context menu, the editable page and the **Text** tab pass axe with no serious violations; the save state is announced through a polite live region (only on *Not saved*, not on every *Saved*).

## Test plan

- **Unit (Vitest):** paste rules on mdast fixtures (each row of the table); title from the first heading and the first-line fallback; content hash; `checkTextSourceEdit` on allowed and refused manifest diffs; activity merge conditions (same source, under 10 min, nothing logged in between).
- **Saver (Vitest, fake timers):** debounce at 400 ms, max wait at 2 s, one in flight with edits queued, flush on hide and on file switch, backoff on `busy`, stop on `conflict`, read-only and retry on `run_active`.
- **Golden files:** `test/fixtures/ingest/text/` with clipboard HTML captured from Chrome for a news article, a Google Doc, a Notion page, a Word document, a Gmail message and a GitHub README, plus plain-text and markdown cases. The client transform and the server cleanup must give the same body for each. `npm run test:golden` rewrites them.
- **Integration (local Supabase, temp data dirs):** criteria 2, 4, 7, 10–15, 18, 19 through the API, checking the wiki folder, the manifest and the activity table directly. A crash test kills the process after a save's journal write and checks the replay leaves the new text on disk.
- **Browser check (preview, before merging):** criteria 1, 3, 5, 8, 9, 12, 16, 17 in the dev server, including a real paste from each golden source app and a timing check of the 400 ms save.

## Rollout

1. Migration.
2. Storage rule changes and activity merging in the wiki library, with rule tests. URL and PDF tests green.
3. `shared/paste-rules.ts` with unit and golden tests.
4. Create, save and delete routes, with integration tests.
5. Context Menu component, **Sources** always shown, **New page** and **Delete…**.
6. `useTextSourceSave` and the editable reader.
7. **Text** tab, source card, instruction field.
8. Browser check, README section. Nothing new in `.env.example` (the 400 ms and 2 s are constants).
9. P1: same-text notice, **From**, file rename, pasted images, more menu items.

Estimate: 3–4 days for P0. About a day is paste rules and golden files across real clipboards, a day is the saver and the editable reader (flush, retry, conflict, read-only), and a day is the storage rule changes and routes.

## Related changes outside F5

| Change | Where | Why |
| --- | --- | --- |
| Text-source exceptions in `rules.ts`, `source.edited` / `source.deleted` kinds and `mergeInto` in `activity.ts` | [Wiki Storage Without Git](./PRD%20Wiki%20Storage%20Without%20Git.md), *Rules* and *Activity log* (S.14, S.15) | That PRD now carries the text-source exceptions and the editing-session merge; build them with F5 |
| Lease table: `edit` holders for text-source saves | Storage PRD, *The lease* | Already listed; F5 is the first user |
| F3's `extraction_empty` and F4's `no_text_layer` messages get a **Paste the text** button that runs **New page** with the instruction carried over | F3, F4 client | Those errors already say "paste the text instead" |
| The agent panel's "Pasted text and the agent run come next (F5–F6)" line becomes "The agent run comes next (F6)" | `w/[slug].vue` | F5 is done |
| F6 records the `content_hash` it ingested and shows *Changed since the agent read it* | F6 | Text sources can change after a run |
| F9 reuses the context menu, the editable editor and `useTextSourceSave` for `wiki/` pages, with the `page.edited` change and the same merging | F9 | One menu, one editor, one save loop |
| The parent PRD's *raw/ … immutable* line gets "except pasted text sources, which the owner edits" | Parent PRD, *Workspace layout* | Keep the rule and its exception in one place |

## Risks

| Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- |
| Editable sources break citations (F11) when text under a cited anchor is changed after a run | Medium | Medium | F6 tracks the ingested hash and flags changed sources; lint (F14) re-checks citations into changed sources |
| A save is lost: tab killed between keystroke and save, or the server unreachable for a long time | Low | Medium | 400 ms debounce and 2 s max wait bound the loss; `keepalive` flush; *Not saved* stays visible and `beforeunload` asks while anything is unsaved |
| A PDF ingest holds the lease for up to 3 min, and saves wait | Medium | Low | Saves retry with backoff and keep the latest text; the bar says *Saving…*. P1 idea: shorten the PDF ingest's lease to the save step only |
| Clipboard HTML from some apps (Word, Google Docs) converts badly | Medium | Medium | Golden files from each app; the owner sees the result and fixes it; paste-rule tweaks are cheap |
| Client and server cleanup drift apart, and the server's cleaned text replaces the editor's | Medium | Low | One shared module and one set of golden inputs; replacement only when idle |
| Saves every 2 s make the journal and disk busy on a slow VPS | Low | Low | Unchanged saves write nothing; one file per save; 1 MB cap |
| Stray **New page** clicks clutter Sources | Low | Low | Empty pages are deleted on leave, with no activity trace |
| "New page" is read as a wiki page | Medium | Low | See *Open questions* |

## Open questions

- [ ] **Label.** **New page** (as asked) or **New source** / **Paste text**? *Page* means a wiki page everywhere else in the parent PRD, and F9 will add **New page** to the `wiki` folder. Recommended: **New source** on **Sources**, keep **New page** for F9 on `wiki`.
- [ ] **File name.** Keep `raw/text-<date>.md` forever (recommended for P0: stable URLs and citations), or rename the file to the title's slug when the owner leaves the page, as long as no run has read it yet (F5.18)?
- [ ] **Edits after a run.** Allow them freely and flag the source as changed (recommended), or make a text source read-only once a run has ingested it, with **Edit a copy** making a snapshot?
- [ ] **Activity merge window.** 10 minutes of inactivity ends an editing session (recommended), or one row per page per day?
- [ ] **Debounce for very long pages.** Keep 400 ms at any size (recommended while the 1 MB cap holds), or back off to 1 s above 200 KB?

## Implementation status (Nov 26, 2026)

| Done | Not done |
| --- | --- |
| F5.1–F5.15 (P0) and F5.16 (same-text notice) | F5.17–F5.20 (P1: **From**, file rename, pasted images, more menu items) |
| Unit tests (paste rules, the text-source rule, the save loop with fake timers) and integration tests for criteria 2, 4, 7, 10–15 and the sweep | Golden files from real clipboards (Chrome captures of Docs, Notion, Word, Gmail); an axe pass (criterion 20); route-level 401/404 tests (criterion 19) |
| Browser check on the local stack: criteria 1–3, 5, 7, 8, 10, 12, 16, 17 | Criterion 9 (agent run): there's no run yet, so `run_active` is only tested through the API and the save loop's unit test |

**Where the build differs from this PRD**

- The editor applies the paste rules with a ProseMirror plugin (`app/utils/source-editor.ts`) on the changed ranges of every transaction, not with the mdast module: Milkdown turns pasted HTML into ProseMirror nodes directly, without going through markdown. The link, image and HTML helpers (`cleanHref`, `imageNote`, `htmlText`) are shared, so both sides follow the same rules; the server's `cleanText` is the one that counts.
- The server rewrites the body only when a rule changed something. Otherwise it keeps the editor's markdown byte for byte, so Milkdown's serializer and remark's never fight, and `cleaned` comes back only when the text really changed.
- Milkdown's listener reports changes about 200 ms late. The editor also emits an `edit` signal on every transaction, and the save loop reads the markdown from the editor when it saves or flushes. Without this, switching files right after typing lost the last keystrokes.
- A lone `<br />` (Milkdown's kept empty line) is allowed through the HTML rule.
- An instruction-only change updates the row (and its revision) without a file change or an activity row, since the instruction isn't in the file.
- The automatic delete of an empty page uses `forgetSource` in `change()`: it removes every activity row about that source instead of logging `source.deleted`.

