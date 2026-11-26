# PRD: F4 Ingest from PDF Upload

Nov 26, 2026 · @Renato Magalhães · Parent: [PRD LLM Wiki Agent](./PRD%20LLM%20Wiki%20Agent.md) · Depends on: [F3 URL Ingest](./PRD%20F3%20URL%20Ingest.md) · Priority: P0


> **Storage changed (Nov 27, 2026).** [Wiki Storage Without Git](./PRD%20Wiki%20Storage%20Without%20Git.md) removed git. A source is now one *change* (markdown + manifest line) applied by the wiki library, recorded as a `source.added` row in `app.wiki_activity`; the commit-message trailers became that row's `details`, `app.source.commit_sha` became `change_id`, the per-wiki lock is a lease in `app.wiki_lock`, and background `git maintenance` is gone. The progress step `commit` is now `save`. The rest of this PRD (PDF handling, conversion, blobs, dedup, errors) is unchanged.

## Overview

F4 is the second way a source gets into a wiki. The owner drops a PDF on the agent panel, or picks one from disk. The file is uploaded and stored in the blob store by its hash. The server pulls out its text and turns it into structured markdown, with headings, paragraphs, lists and page markers. The markdown is committed to `raw/` with a new line in `raw/sources.json`, the same way F3 does it for a URL.

F4 reuses F3's parts: the blob store, the manifest, the `app.source` table, the source format, `commitFiles`, the per-wiki lock, the SSE progress protocol and the **Add a source** box. What's new is the upload, the PDF-to-markdown converter, page markers for citations, and serving the original PDF to the in-app viewer.

Like F3, F4 stops at the source. The agent run that turns it into pages is F6, and review is F7.

**Where F4 sits in the core loop**

| Step (parent PRD, *Ingest a source*) | Feature |
| --- | --- |
| 1. Upload a PDF, optional instruction | **F4** (F3: URL, F5: text) |
| 2. Convert to markdown, store in `raw/` | **F4**, reusing F3's storage |
| 3. Agent run streams plan and page writes | F6 |
| 4–5. Changeset review, accept or reject | F7 |

### Storage

Nothing new. It follows F3's split: markdown in git, the original outside it.

| What | Lives in | Path or key |
| --- | --- | --- |
| Converted markdown (immutable) | Git, on `main` | `raw/<slug>.md` |
| Manifest line | Git, on `main` | `raw/sources.json` (`kind: "pdf"`, `hash: "<sha256>.pdf"`) |
| The uploaded PDF, byte for byte | Blob store | `<wikiId>/<sha256>.pdf` |
| Listing, dedup, run input | Postgres `app.source` | Rebuilt from the manifest if lost |

- **The PDF never goes into git.** `commitFiles` already refuses anything under `raw/` that isn't `.md`. A 50 MB PDF in history would undo everything in [Shrinking the wiki git object store](./Shrinking%20the%20wiki%20git%20object%20store.md).
- **The original is kept byte for byte.** It's what the viewer shows when a citation is clicked (F11), and it lets a better converter (or OCR, P2) redo the markdown later without asking the owner for the file again.
- **The hash is the dedup key.** The same file uploaded twice has the same SHA-256, so duplicates are found before any parsing happens.

## Goals and non-goals

**Goals**

1. A typical text PDF (a paper, a report, an ebook chapter) becomes a readable `raw/` source. A 20-page paper takes under 15 s from drop to commit (p50), and a 300-page book under 2 min.
2. The markdown keeps the document's structure: headings at the right levels, whole paragraphs (no line-per-line breaks, no split words), lists, and reading order across two-column layouts.
3. Running headers, footers and page numbers are removed, but every page boundary is kept as a marker, so the agent can cite `raw/<slug>.md#page-12` and the viewer can open the PDF at page 12 (F11).
4. The PDF goes to the blob store, never into git. Adding a PDF source adds one `.md` file and one manifest line to the repo, and nothing else.
5. A hostile or broken PDF can't crash the server, use up its memory, or block other requests. Parsing runs in a worker thread with memory and time limits.
6. A PDF that can't be turned into text (scanned images, password-protected, corrupt) fails with a clear reason and a next step. It never leaves an empty source behind.
7. F3's progress, error and duplicate UX works the same for PDFs. The owner learns one box, not two.

**Non-goals**

- OCR of scanned PDFs. F4 detects them and says so. OCR (a small vision model or Tesseract) is P2, re-run from the stored original.
- Extracting figures and embedded images. The text says where a figure was (`*[Figure on page 4]*` when the caption is found). The original is one click away. Rendering figures to PNG is P2.
- Real tables. Table text is kept in reading order, one row per line. Turning it back into GFM tables is P2 (small-model cleanup, like F3.20).
- Math as LaTeX. Equations come through as the PDF's text, which is often garbled. The page marker points to the original.
- DOCX, EPUB and other formats (F16).
- Editing, annotating or highlighting the PDF. The `/reader` prototype's annotation features stay where they are.
- Keeping links found inside the PDF (link annotations). P2.

## User stories

| # | As the owner I want to… | So that… |
| --- | --- | --- |
| U1 | drag a PDF onto the agent panel, or pick it with a button | adding a paper takes one step |
| U2 | see upload and parsing progress ("Reading page 120 of 300") | I know a big book is still moving |
| U3 | read the extracted text right away, with page markers | I can check it came through before the agent uses it |
| U4 | open the original PDF at a given page from the source | I can check a figure, table or equation the text lost |
| U5 | be told when I've already added this file | I don't add duplicates by accident |
| U6 | get a clear reason when a PDF is scanned or locked | I know to paste the text (F5) or wait for OCR |
| U7 | leave an optional instruction ("only chapter 3 matters") | the agent run (F6) knows what I care about |

## Key flows

**Add a PDF**

1. The **Add a source** box gets two tabs, **Link** and **PDF** (F5 will add **Text**). The PDF tab is a drop zone with **Choose file** and the same optional **Instruction** toggle as F3. Dropping a PDF anywhere on the agent panel switches to the PDF tab and starts the upload.
2. The client checks the type (`.pdf` or `application/pdf`) and the size (≤ 50 MB) before uploading. If either fails, it says so inline and uploads nothing.
3. The client computes the file's SHA-256 (`crypto.subtle.digest`, under a second for 50 MB) and asks `GET /api/wikis/:id/sources?original=<sha256>.pdf`. If a source already has it, the box shows the duplicate message (see below) without uploading.
4. **Upload.** `PUT /api/wikis/:id/uploads` with the raw bytes (`Content-Type: application/pdf`). It uses `XMLHttpRequest` so the box can show *Uploading 12 of 38 MB…*. The server checks the bytes and stores them in the blob store, and answers `{ original: "<sha256>.pdf", bytes }`.
5. **Convert.** `POST /api/wikis/:id/sources { kind: 'pdf', original, filename, instruction?, allowDuplicate? }` with `Accept: text/event-stream`. Progress: *Opening PDF… → Reading page 37 of 212… → Building markdown… → Committing…*
6. On success, the tree refreshes, the new source opens in the viewer, and the panel shows F3's source card with pages instead of images ("212 pages · 61,400 words").
7. On failure, the box keeps the file selected and shows the error inline with its next step (see *Errors*). **Try again** re-runs step 5 only. The upload is already stored.

Splitting upload and conversion keeps both steps simple. The upload gets real progress through XHR, which `fetch` can't report. The conversion gets F3's SSE stream unchanged. A failed or cancelled conversion doesn't mean uploading 50 MB again.

**Duplicate PDF**

Same as F3's duplicate URL, keyed by the file's hash instead of its URL. The box shows "Already added on *Nov 20* as *raw/attention-is-all-you-need.md*" with **Open** and **Add again**. **Add again** sends `allowDuplicate: true` and gets a new source with `snapshot_of` set. This is rarely useful for a file whose bytes are the same, but it lets the owner re-run a better converter on an old upload (P2) without new rules. A *new version* of a paper is a different file with a different hash, so it isn't a duplicate at all.

**Read a PDF source**

- In the tree under **Sources**, labeled by title, with a small PDF icon to tell it apart from web sources.
- The viewer header shows the file name, page count, author, date added and word count, plus **Open PDF**.
- Page markers render as thin labeled dividers ("Page 12"). Each has the anchor `page-12`, so `#page-12` in a URL or a citation scrolls to it.
- **Open PDF**, in the reader's top bar (which stays put while the note scrolls), opens the original in the in-app PDF viewer (the `pdfjs-dist` viewer from `/reader`), at the page of the last marker above the top of the visible text. The PDF is fetched from the blob route and rendered by pdf.js with scripting off. The browser's own PDF plugin never sees it.

## The source format

### Source markdown (`raw/<slug>.md`, in git)

**Slug.** From the title, using F3's `sourceSlug` (60 characters, `-2`, `-3` on collision). No usable title → the file name without `.pdf`.

**Title.** The first of these that looks real:

1. The PDF's `Title` metadata, unless it's empty, looks like a file name (`*.docx`, `Microsoft Word - …`, `untitled`) or is under 4 characters.
2. The largest text on page 1, if it's 1–3 lines long and above body size.
3. The file name without `.pdf`, with `_` and `-` turned into spaces.

**Front matter**

```yaml
---
source_id: 01jdx3k9q2m4
kind: pdf
title: "Attention Is All You Need"
filename: "1706.03762v7.pdf"   # as uploaded; only used for display
author: "Ashish Vaswani, Noam Shazeer, …"   # PDF Author metadata, if present
published: 2017-06-12          # PDF CreationDate, if present and plausible (after 1993, not in the future)
lang: en                       # PDF Lang, else guessed from the text; omitted if unsure
added_at: 2026-11-26T14:02:11Z
pages: 15
word_count: 6120
snapshot_of: null
---
```

`url` and `canonical_url` are absent. `added_at` takes the place of F3's `fetched_at`, since nothing was fetched.

**Body rules**

- Starts with `# <title>`. Headings in the document are shifted so none is above `##`.
- **Page markers.** Before the first block of every page there's a line on its own: `[Page 12](#page-12)`. It's plain markdown: a link to its own anchor. It reads fine in Obsidian and in `cat`, and the agent can find it with `rg -n '^\[Page 12\]'`. The viewer recognizes a paragraph that is only this link, gives it `id="page-12"` and renders it as a divider. The pattern and the anchor function live in `shared/` next to the heading-anchor function, so the converter, the renderer and F11 agree. A paragraph that runs across a page break is kept whole, and the marker goes before it. So the text cited at `#page-12` may start at the bottom of page 11.
- **Headings.** If the PDF has an outline (bookmarks), its entries are the headings. Their nesting gives the level, and each one is matched to the text line it points at. An entry with no matching line is inserted where it points (or at the end of its page). If there's no outline, headings are guessed: lines set noticeably larger than the body text (≥ 1.15×) that are short (≤ 15 words), don't end with a period and stand alone. pdf.js's text layer doesn't say which font is bold, so bold at body size isn't used. Distinct heading sizes, largest first, map to `##`, `###`, `####`. Numbered lines like `3.2 Attention` are headings at the depth of their numbering.
- **Paragraphs.** Lines are joined into paragraphs. A new paragraph starts at a vertical gap larger than 1.4× the line height, or at a first-line indent. Hyphenated line ends are joined (`exam-` + `ple` → `example`) when the next line starts with a lowercase letter. Ligatures (`ﬁ`, `ﬂ`, `ﬀ`) are expanded.
- **Lists.** Lines starting with a bullet (`•`, `◦`, `▪`, `–`, `-`) or a number (`1.`, `(a)`, `i.`) become list items. Continuation lines indented under them are joined to the item.
- **Reading order.** Each page is split into columns when its lines fall into two (or three) groups by left edge, with a clear gutter between them. Columns are read left to right, and full-width blocks (title, abstract, wide figures) stay where they are. This matters most for papers, the researcher persona's main source.
- **Dropped:** running headers and footers (lines in the top or bottom 8% of the page whose text, with digits removed, repeats on at least half the pages), standalone page numbers, and rotated text (side labels like arXiv's, diagonal watermarks). Invisible text (render mode 3) is kept: pdf.js's text layer doesn't mark it, and in an OCR'd scan it is the only text there is.
- **Footnotes** (small text at the bottom of a page, starting with a number or symbol) are kept as a paragraph at the end of that page's text, before the next marker.
- **Figures.** A caption line (`Figure 3:`, `Fig. 3.`, `Table 2:`) is kept as its own paragraph in italics. Images themselves aren't extracted (see *Non-goals*).
- Pure markdown, no HTML, as in F3. Characters that markdown would read as syntax (`*`, `_`, `#` at line start, `[`) are escaped.
- Ends with the F3-style footer: `---` then `Converted from <filename> (212 pages) on <date>.` and, when relevant, `Pages with no text: 4, 17 (likely images or scans).`

### The manifest line

```json
{"id":"01jdx3k9q2m4","kind":"pdf","path":"raw/attention-is-all-you-need.md","hash":"3f9c….pdf","title":"Attention Is All You Need","assets":[],"added":"2026-11-26"}
```

The existing schema covers it unchanged: `kind: "pdf"` is already allowed, `hash` is the PDF's blob name, `url` is absent and `assets` is empty.

### Limits

| Limit | Value | When exceeded |
| --- | --- | --- |
| File size | 50 MB (parent PRD) | Client refuses before upload; server `413 too_large` counted on the stream |
| Pages | 300 (parent PRD) | `413 too_many_pages`, "Split it into parts of 300 pages or fewer." |
| Markdown output | 2 MB | `413 too_large`. F3's cap is 1 MB, but 300 dense pages can reach 1.5 MB. A single 2 MB blob packs to well under 1 MB and is written once |
| Text found | At least 100 words, and text on at least 30% of pages | `422 no_text_layer` (scanned PDF) |
| Parse time | 3 min for the conversion step | `504 timeout`; the worker is terminated; nothing is committed |
| Worker memory | 1 GB heap (`resourceLimits.maxOldGenerationSizeMb`) | Worker dies → `422 unreadable_pdf` |
| Staged uploads | 3 per wiki, unreferenced | Oldest staged upload is deleted when a 4th arrives |

## Pipeline

### Upload (`PUT /api/wikis/:id/uploads`)

| Step | Does |
| --- | --- |
| 1. Auth and wiki | F1 session, F2 ownership check, as every wiki route |
| 2. Type | `Content-Type` must be `application/pdf`. A non-simple content type also means a cross-site page can't send this request without a CORS preflight, which the server doesn't allow |
| 3. Read | Stream the request body, counting bytes; abort with `413` past 50 MB. Buffering 50 MB in memory is fine for one user and one ingest at a time |
| 4. Sniff | The first 1024 bytes must contain `%PDF-`. Otherwise `415 not_a_pdf`, whatever the extension said |
| 5. Store | `blobStore.put(wikiId, '<sha256>.pdf', bytes)`. Skipped if it already exists |
| 6. Answer | `201 { original, bytes }`. If a source already has this `original`, `409 duplicate` with the same body as F3, so a client that skipped the hash check still gets the message |

The upload doesn't take the wiki's ingest lock. The blob is only staged: nothing names it until a commit does. If the owner never converts it, it's an unreferenced blob, and F3's sweep removes it after 24 h. The *Staged uploads* limit caps what can pile up between sweeps.

### Convert (`ingestPdf`)

`server/utils/ingest/pdf.ts` exports `ingestPdf(wikiId, { original, filename, instruction, allowDuplicate }, opts)`, with the same `IngestOptions` as `ingestUrl` (progress, abort signal, test hooks). F6's worker can call it unchanged.

| Step | Does | Where |
| --- | --- | --- |
| 1. Check | `original` matches `^[0-9a-f]{64}\.pdf$` and exists in this wiki's blob prefix; else `404 upload_not_found` ("Upload the file again.") | `pdf.ts` |
| 2. Duplicate check | By `original` in `app.source`, unless `allowDuplicate` | `sources.ts` |
| 3. Lock | `tryLockWiki`, else `409 busy` (F3.8) | `wiki-locks.ts` |
| 4. Parse | Start a worker thread with the bytes. It opens the PDF with pdf.js and streams back, page by page, the text items (string, position, size, font, bold, render mode), plus the metadata, the outline and the page count. The parent posts `pages` progress per page | `pdf-worker.ts` |
| 5. Layout | Per page: lines from items, columns, reading order, header and footer detection across all pages, paragraphs, lists, headings, footnotes. Pure function from items to blocks | `pdf-layout.ts` |
| 6. Markdown | Blocks to markdown with the body rules above, then F3's `tidy` | `pdf-markdown.ts` |
| 7. Text check | Word and page coverage against *Limits*; `422 no_text_layer` if too little | `pdf.ts` |
| 8. Commit | One commit on `main`: `raw/<slug>.md` plus the manifest line, through F3's `sourceStore.commitAndRecord`. The blob is already stored, so the order *blobs → commit → row* holds | `sources.ts` |
| 9. Maintain | `git maintenance run --auto` in the background, holding the lock (F3.14) | `wiki-repo.ts` |

**Why pdf.js.** It's already a dependency (the `/reader` viewer). It gives positions, sizes and fonts per text item, which the layout step needs. And it's the same engine the viewer uses to open the original, so page numbers in markers and in the viewer always agree. Poppler's `pdftotext -layout` is the main alternative. It's fast and good at columns, but it's one more system binary for the VPS (next to `git`), and it loses font sizes, so headings would have to be guessed from text alone. It stays a fallback to try if the golden files show pdf.js layout work isn't good enough (see *Open questions*).

**Why a worker thread.** Parsing a 300-page PDF is seconds of CPU, and a hostile PDF can be built to use a lot of memory or loop. In a worker thread, Nitro keeps serving other requests, the heap is capped, and a timeout can `terminate()` it without touching the main process.

**pdf.js settings in the worker:** the legacy build for Node; `enableXfa: false`; `disableFontFace: true`; `useSystemFonts: false`; `stopAtErrors: false` (skip broken pages, count them in the footer); no `standardFontDataUrl` or `cMapUrl` fetched over the network. CMaps are read from `node_modules/pdfjs-dist/cmaps/` so CJK text extracts correctly. No password is ever passed. (pdf.js 6 removed `isEvalSupported`: it no longer uses `eval` at all.)

### The commit message

Same shape as F3's, so the activity log (F13) reads both alike:

```
Add source: Attention Is All You Need

Source-Id: 01jdx3k9q2m4
Kind: pdf
Path: raw/attention-is-all-you-need.md
Original: 3f9c….pdf
Filename: 1706.03762v7.pdf
Pages: 15 (0 without text)
```

### Shared code with F3

F3's `ingestUrl` holds the lock, deadline and abort wiring, the front-matter writer and the commit-message builder inline. F4 moves them to `server/utils/ingest/source-commit.ts` (`withIngestLock`, `frontMatter`, `sourceCommitMessage`), and `ingestUrl` and `ingestPdf` both use it. F5 will too. The move changes no F3 behavior, and F3's tests must pass unchanged.

## Security: parsing untrusted files

A PDF is a complex binary format, and parser bugs are a classic attack surface. F4 assumes any upload can be hostile, even though the owner chose it, because a PDF downloaded from the web is someone else's file.

| Threat | Mitigation |
| --- | --- |
| Parser exploit or crash | pdf.js is memory-safe JavaScript with no native code; it runs in a worker thread, so a crash kills the worker and returns `422 unreadable_pdf`, not the server |
| Memory bomb (huge page counts, decompression bombs in streams) | Page cap checked right after open, before reading pages; worker heap capped at 1 GB; 3 min timeout with `terminate()` |
| CPU loop | Same timeout; one conversion at a time per wiki (F3.8) |
| JavaScript inside the PDF | pdf.js runs PDF scripts only through a scripting manager, which neither the worker nor the viewer sets up; XFA is off; pdf.js 6 has no `eval` path |
| PDF served from the app's origin | The blob route serves `.pdf` only to the app's fetch: `Content-Type: application/pdf`, `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`. Opening the URL directly downloads the file instead of rendering it with the browser's plugin on our origin. The viewer fetches the bytes and hands them to pdf.js |
| Network access from the PDF (remote fonts, XFA, links) | No URLs are fetched by the parser; link annotations aren't followed or kept |
| Upload that isn't a PDF (HTML or SVG renamed `.pdf`) | Magic bytes checked at upload; the stored blob is never served as anything but `application/pdf` with `attachment` |
| Path traversal through the file name | The file name is only written into front matter and the commit message (escaped, cut to 200 characters, control characters removed). It never becomes a path. Paths come from the slug function and the hash |
| Reading another wiki's PDF | The blob route serves a `.pdf` only if this wiki's manifest on `main` names it as a `hash`, and builds the key from the authorized wiki's id (same rule as F3's images) |
| Converting another wiki's upload | `ingestPdf` only looks up `original` under the current wiki's prefix. Knowing a hash from another wiki gives `404 upload_not_found` |
| Prompt injection in the text, including invisible text | F4 stores the text as is, invisible text included (pdf.js can't tell it apart, and OCR'd scans need it). F6 wraps sources as untrusted data (parent PRD, *Security*). See *Risks* |
| Filling the disk | 50 MB cap, staged-upload cap per wiki, sweep after 24 h, behind F1's session |

## Data model

One new migration, `…_source_pdf.sql`:

```sql
alter table app.source add column page_count integer check (page_count > 0);
create index source_wiki_original on app.source (wiki_id, original) where original is not null;
```

- `page_count` is set for `kind = 'pdf'` and null otherwise. The source list and card show it without reading git.
- The `original` index is the dedup lookup (by hash), like `canonical_url` is for URLs.
- `site_name` holds the PDF's author for display, so the list shows something under the title. `url` and `canonical_url` stay null.
- The sweep that rebuilds missing rows (F3.16) reads `pages` and `author` from the front matter too.

`SourceSummary` gets `pageCount: number | null`. The file name stays in the front matter, where the viewer reads it (see *Open questions*).

`IngestProgress.step` gets `'open' | 'pages' | 'build'` next to F3's steps. `'commit'` is shared.

## API

| Method and path | Does |
| --- | --- |
| `PUT /api/wikis/:id/uploads` | Raw PDF body. Stores it as a staged blob. `201 { original, bytes }`, or `409 duplicate`, `413`, `415` |
| `POST /api/wikis/:id/sources` | Body is now a union on `kind`: F3's `{ kind: 'url', … }` or `{ kind: 'pdf', original, filename, instruction?, allowDuplicate? }`. Same JSON and SSE behavior as F3, including abort on disconnect before the commit (the staged upload stays) |
| `GET /api/wikis/:id/sources?original=<name>` | Filter for the client's pre-upload duplicate check. Returns `[]` or the matching source |
| `GET /api/wikis/:id/blobs/:file` | Now also serves `<sha256>.pdf` when the manifest lists it as a source's `hash`, with the headers in *Security*. HTML originals are still never served |

`filename` is validated as 1–255 characters, no control characters. It's only used for display, so the server doesn't check that it matches the upload.

### Errors

| Status | `error` | Message and next step shown in the box |
| --- | --- | --- |
| 404 | `upload_not_found` | "That upload expired. Choose the file again." |
| 409 | `duplicate` | "Already added on *date*." **Open** / **Add again** |
| 409 | `busy` | As in F3 |
| 413 | `too_large` | "This PDF is over 50 MB." / "This PDF's text is too long to add (over 2 MB)." |
| 413 | `too_many_pages` | "This PDF has *412* pages. The limit is 300: split it into parts." |
| 415 | `not_a_pdf` | "This file isn't a PDF." |
| 422 | `encrypted` | "This PDF is password-protected. Save an unlocked copy and try again." |
| 422 | `no_text_layer` | "This PDF looks like scanned images, with no text to extract. Paste the text instead, or wait for OCR." (F5) |
| 422 | `unreadable_pdf` | "This PDF couldn't be read. It may be damaged." |
| 504 | `timeout` | "This PDF took too long to convert." |

## Functional requirements

| ID | Requirement | Priority |
| --- | --- | --- |
| F4.1 | Migration: `page_count`, `original` index | P0 |
| F4.2 | `PUT …/uploads`: type check, streamed 50 MB cap, magic bytes, staged blob, duplicate answer | P0 |
| F4.3 | Worker-thread PDF reader: pdf.js with the settings above, per-page streaming, page cap at open, heap cap, timeout, `encrypted` and `unreadable_pdf` detection | P0 |
| F4.4 | Layout: lines, columns, reading order, header and footer removal, paragraphs with de-hyphenation, lists, footnotes, captions | P0 |
| F4.5 | Headings from the outline when present, else from font size and weight, with numbered-heading depth | P0 |
| F4.6 | Page markers `[Page N](#page-N)`, from a shared function the viewer also uses | P0 |
| F4.7 | Title, author, date and language from metadata with the fallbacks above | P0 |
| F4.8 | `ingestPdf` and the `kind: 'pdf'` branch of `POST …/sources`: SSE progress per page, commit with trailers, row, maintenance | P0 |
| F4.9 | `no_text_layer` detection and the footer note for pages without text | P0 |
| F4.10 | Duplicate detection by hash, client-side pre-check and server-side; `allowDuplicate` snapshots | P0 |
| F4.11 | Extract `source-commit.ts` from `url.ts`; F3 tests pass unchanged | P0 |
| F4.12 | **Add a source** box: Link / PDF tabs, drop zone, panel-wide drop, XHR upload progress, conversion progress, errors, **Try again** | P0 |
| F4.13 | Viewer: page markers as dividers with anchors; header with file name, pages, author; PDF icon in the tree | P0 |
| F4.14 | Blob route serves manifest-listed `.pdf` originals with `attachment` and the sandbox CSP | P1 |
| F4.15 | **Open PDF**: the in-app pdf.js viewer opens the original at the current marker's page | P1 |
| F4.16 | Staged-upload cap per wiki, oldest deleted first | P1 |
| F4.17 | PDF URLs: F3's `use_pdf_upload` case downloads the PDF (safe fetch, 50 MB cap) and continues as F4, with `url` set in the front matter | P1 |
| F4.18 | OCR for scanned PDFs, re-run from the stored original | P2 |
| F4.19 | Figures rendered to PNG as source assets; GFM tables and LaTeX through small-model cleanup | P2 |

## Client

| Path | Purpose |
| --- | --- |
| `app/components/agent/AddSource.vue` | Link / PDF tabs; shared instruction field and error area |
| `app/components/agent/PdfDrop.vue` | Drop zone, file picker, size and type checks, hash, upload progress |
| `app/composables/useSources.ts` | `uploadPdf(file)` (hash → pre-check → XHR `PUT`, exposes `uploadProgress`), `add()` takes the `pdf` kind; progress steps `open`, `pages`, `build` |
| `app/components/agent/SourceCard.vue` | Pages and words for PDFs; images for URLs |
| `app/components/MarkdownEditor.vue` (viewer mode) | Renders page-marker paragraphs as dividers with `id="page-N"` |
| `app/pages/w/[slug].vue` | Panel-wide drop target; **Open PDF** in the source header |
| `app/components/wiki/TreeNode.vue` | PDF icon for `kind: 'pdf'` sources |

At 375 px the **Add source** dialog from F3 gets the same tabs. Drag and drop isn't available on phones, so the PDF tab shows **Choose file** first.

## Acceptance criteria

1. Uploading and converting a fixture two-column paper (title, abstract, numbered sections, footnotes, a figure caption, running header, page numbers) creates one commit on `main` titled `Add source: <title>`. Its diff adds `raw/<slug>.md` and one line to `raw/sources.json`, and nothing else. The blob store holds the PDF under `<wikiId>/<sha256>.pdf`, byte-identical to the upload.
2. The markdown for that paper matches its golden file. It has the front matter above, `##` for numbered sections and `###` for subsections, one `[Page N](#page-N)` marker per page in order, no running header or page number lines, no line ending in a hyphen followed by a lowercase line, and the left column's text before the right column's on every page. It contains no HTML.
3. A PDF with an outline gets its headings from the outline, at the outline's nesting depth.
4. After 20 PDF ingests into one wiki, `git rev-list --objects --all` lists no path under `raw/` other than `.md` files and `sources.json`, and no blob over 2 MB.
5. Uploading the same file twice: the client's pre-check shows the duplicate without uploading. A direct `PUT` gets `409 duplicate`. `allowDuplicate: true` creates `<slug>-2.md` with `snapshot_of` set.
6. A scanned PDF (images only) returns `422 no_text_layer`. A password-protected PDF returns `422 encrypted`. A truncated PDF returns `422 unreadable_pdf`. An HTML file named `.pdf` returns `415 not_a_pdf`. None of them leaves a commit or a row.
7. A 301-page PDF returns `413 too_many_pages` before its pages are read. A 51 MB upload is cut off at 50 MB with `413`.
8. A PDF built to make pdf.js use too much memory or time (fixture: a large decompression bomb stream) ends with `422` or `504`. The server keeps answering other requests during it, measured by a concurrent `GET /api/wikis` returning in under 200 ms.
9. A 300-page text PDF converts in under 2 min on the VPS, and progress events arrive for every page.
10. Closing the SSE stream during conversion terminates the worker and commits nothing. A second `POST` with the same `original` succeeds without uploading again.
11. The blob route serves a listed PDF with `attachment`, `nosniff` and `default-src 'none'; sandbox`. It returns `404` for a PDF another wiki lists, for a staged upload no manifest names yet, and for HTML originals.
12. `POST …/sources` with another wiki's `original` returns `404 upload_not_found`.
13. Every page marker the viewer renders has the same anchor the shared function computes, and `#page-12` in the URL scrolls to it.
14. F3's unit, golden and integration tests pass unchanged after the `source-commit.ts` move.
15. Every new endpoint returns `401` without a session and `404` for a wiki id the owner doesn't have.
16. The PDF tab works by keyboard (the drop zone is a button that opens the file picker), announces upload and conversion progress through a live region, passes axe with no serious violations, and works at 375 px.

## Test plan

- **Unit (Vitest):** title fallback rules (junk metadata, file names); header and footer detection on synthetic pages; column split; paragraph joining and de-hyphenation; list and numbered-heading detection; heading levels from size ranks; page-marker anchor function; ligature expansion; markdown escaping.
- **Layout unit tests on item lists, not PDFs.** `pdf-layout.ts` takes plain arrays of text items, so most cases are small JSON fixtures that are easy to read and change. The worker's output for each golden PDF is saved too, so layout changes can be tested without pdf.js.
- **Converter golden files:** `test/fixtures/ingest/pdf/` with small PDFs and their expected markdown: a two-column paper, a single-column report with an outline, a slide deck exported to PDF, a book chapter with footnotes, a CJK document, a scanned page, a password-protected file. Keep each under 300 KB, and use only files we made or that are public domain. `npm run test:golden` rewrites them, as for F3.
- **Integration (Vitest + `@nuxt/test-utils`, local Supabase, temp data dirs):** criteria 1 and 4–15 through the API, checking the repo with `git` and the blob directory directly.
- **Live check (manual, before merging):** 20 real PDFs across the personas: arXiv papers, a government report, a company 10-K, a textbook chapter, slides, a scanned contract. Record which convert well. Under 15 of 20 good means layout needs work before F6 builds on it.

## Rollout

1. Migration.
2. Move shared ingest code to `source-commit.ts`; F3 tests green.
3. Upload route and the blob-route PDF case, with tests.
4. Worker and pdf.js settings, with the limit and hostile-file tests. Do this before the layout work, so every later test runs inside the limits.
5. Layout and markdown, with the golden files. This is where most of the time goes.
6. `ingestPdf` and the API branch.
7. Client: tabs, drop zone, upload, viewer markers and header.
8. Live check, README section, nothing new in `.env.example` (limits are constants, like F3's).
9. P1: **Open PDF**, staged-upload cap, PDF URLs.

Estimate: 4–5 days for P0. About 2 days of that is layout quality (columns, headings, headers and footers) on real PDFs, half a day is the worker and its limits, and a day is the client.

## Related changes outside F4

| Change | Where | Why |
| --- | --- | --- |
| F3's `use_pdf_upload` message changes to "This link is a PDF. Download it and drop it here." until F4.17 lands, then goes away | F3 code | The PDF tab is next to the Link tab now |
| `read_source(id, range?)` accepts a page range for PDF sources (`pages: [12, 14]`), resolved through the page markers | Parent PRD, *Custom tools* (F6) | Lets the agent read a long book a chapter at a time |
| Citations to PDF sources use `raw/<slug>.md#page-N`; clicking one in the viewer opens the PDF at page N | F11 | Page markers are the passage anchors F11 needs for PDFs |

## Risks

| Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- |
| Layout heuristics fail on some documents (odd columns, sidebars, forms) | High | Medium | Golden files from varied sources; the owner reads the source before F6 runs; the original is kept, so a better converter (Poppler, or P2 model cleanup) can redo it; page markers always let the owner check the PDF |
| Scanned PDFs are common in the owner's sources | Medium | Medium | Clear `no_text_layer` error now; OCR as P2 from the stored original, no re-upload |
| Hidden text (invisible, white on white, tiny fonts) carries prompt injection | Low | Medium | F6 treats sources as untrusted; review in F7. P1 idea: read render mode and fill color from the operator list and drop hidden text unless the page has no other text (OCR'd scans) |
| Tables and equations come out garbled, and the agent cites wrong numbers | Medium | Medium | Page marker on every page so the claim can be checked against the PDF; lint (F14) flags numbers cited from pages with low text quality; P2 cleanup |
| pdf.js text extraction changes between versions | Low | Low | Golden files catch it; pin `pdfjs-dist` and update deliberately |
| Blob store grows with PDFs | Low | Low | ~30 PDFs a month at ~3 MB is ~1 GB a year outside git; R2 (F3.18) makes it cents |

## Open questions

- [x] **Decided (Nov 26, 2026): visible links.** Page markers as `[Page 12](#page-12)` links (recommended: plain markdown, visible, readable in Obsidian), or invisible link reference definitions (`[page-12]: #`), or a separate page map stored next to the source? Invisible markers keep the text cleaner but are easy to lose in other tools, and the agent can't see them in rendered output.
- [x] **Decided: two steps.** Two-step upload then convert (recommended: real upload progress, no re-upload on retry), or one multipart `POST` that does both? One request is simpler but can't show upload progress and SSE at the same time from `fetch`.
- [x] **Decided: pdf.js**, revisit after the live check. pdf.js for extraction (recommended: already a dependency, gives font sizes, matches the viewer's page numbers), or Poppler's `pdftotext`? Decide after the golden files: switch only if pdf.js layout can't reach 15 of 20 in the live check.
- [x] **Decided: abort on close** for P0. Abort the conversion when the stream closes (recommended for P0, consistent with F3), or keep converting in the background and show the source when it lands? A 300-page book takes up to 2 min, which is long to keep a tab open. The background option needs F6's job queue, so it could move there.
- [x] **Decided: 2 MB for PDFs.** Raise the markdown cap to 2 MB for PDFs only (recommended), or keep F3's 1 MB and lower the page limit?
- [x] **Decided: front matter only.** Store `filename` on the row (one more column) or only in front matter? Recommended: front matter only. The viewer reads it there, and the list shows the title.

## Implementation status (Nov 26, 2026)

| Done | Not done |
| --- | --- |
| F4.1–F4.13 (P0), F4.14 (blob route serves PDFs), F4.15 (**Open PDF**), F4.16 (staged-upload cap) | F4.17 (PDF URLs through F3: the URL path still answers `use_pdf_upload`, now pointing to the PDF tab), F4.18–F4.19 (P2) |
| Unit and golden tests; integration tests for criteria 1–8, 10–12 and the sweep | The 20-PDF live check; an axe pass (criterion 16); the 300-page timing on the VPS (criterion 9); route-level 401/404 tests (criterion 15) |

**Where the build differs from this PRD**

- Golden fixtures are built in code (`test/helpers/make-pdf.ts`, `test/fixtures/ingest/pdf/specs.ts`), not committed PDFs, except one password-protected file made with Ghostscript. No CJK fixture yet: the test writer only has Helvetica.
- Bold at body size isn't a heading signal, and invisible text isn't dropped (see *Body rules*).
- `nuxt.config.ts` lists pdf.js's runtime files in `nitro.externals.traceInclude`. The worker loads pdf.js by path, so the build's tracer doesn't see it.

