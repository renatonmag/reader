# PRD: F3 Ingest from URL

Nov 26, 2026 · @Renato Magalhães · Parent: [PRD LLM Wiki Agent](./PRD%20LLM%20Wiki%20Agent.md) · Depends on: [F2 Wiki Lifecycle](./PRD%20F2%20Wiki%20Lifecycle.md) · Follows: [Shrinking the wiki git object store](./Shrinking%20the%20wiki%20git%20object%20store.md) · Priority: P0


> **Storage changed (Nov 27, 2026).** [Wiki Storage Without Git](./PRD%20Wiki%20Storage%20Without%20Git.md) removed git. A source is now one *change* (markdown + manifest line) applied by the wiki library, recorded as a `source.added` row in `app.wiki_activity`; the commit-message trailers became that row's `details`, `app.source.commit_sha` became `change_id`, the per-wiki lock is a lease in `app.wiki_lock`, and background `git maintenance` is gone. The progress step `commit` is now `save`. The rest of this PRD (URL handling, conversion, blobs, dedup, errors) is unchanged.

## Overview

F3 is the first way a source gets into a wiki. The owner pastes a URL into the agent panel. The server fetches the page, pulls out the article, converts it to clean markdown, and downloads its images. The markdown is committed to the wiki's `raw/` folder, together with a new entry in the source manifest `raw/sources.json`. The fetched HTML and the images go to a content-addressed **blob store** outside git.

F3 stops at the source. Turning it into wiki pages is F6 (agent ingest run), and reviewing those pages is F7. After F3, a source shows up in the page tree under **Sources** and opens in the viewer, and the agent panel says the agent run is coming with F6. F3 also sets up what F4 (PDF) and F5 (pasted text) will reuse: the blob store, the manifest, the `app.source` table, the source format, and a way to commit files to a bare repo.

**Where F3 sits in the core loop**

| Step (parent PRD, *Ingest a source*) | Feature |
| --- | --- |
| 1. Paste a URL, optional instruction | **F3** (URL), F4 (PDF), F5 (text) |
| 2. Convert to markdown, store in `raw/` | **F3** |
| 3. Agent run streams plan and page writes | F6 |
| 4–5. Changeset review, accept or reject | F7 |

### Storage: markdown in git, originals and images outside it

This follows the parent PRD's *Wiki storage* section and [Shrinking the wiki git object store](./Shrinking%20the%20wiki%20git%20object%20store.md). Only markdown and the manifest go into git. Binaries and originals go to the blob store by content hash.

| What | Lives in | Path or key |
| --- | --- | --- |
| Converted source markdown (immutable) | Git, on `main` | `raw/<slug>.md` |
| Source manifest | Git, on `main` | `raw/sources.json` |
| Original: the fetched HTML, as UTF-8 | Blob store | `<wikiId>/<sha256>.html` |
| Images | Blob store | `<wikiId>/<sha256>.<ext>` |
| Listing, dedup, run input | Postgres `app.source` | Rebuilt from the manifest if lost |

- **The markdown stays in git** so that the sandbox's `git archive` snapshot (parent PRD, *Run lifecycle*) already contains every source. The agent's `rg` and `cat` work on `raw/` with nothing extra to copy in. Markdown packs well, and the 1 MB cap per source (see *Limits*) keeps any one file small.
- **The original HTML is kept** so that a better converter later (P2 model cleanup, a Readability upgrade) can turn it into a new snapshot without fetching again. The page may have changed or disappeared by then. F4 stores PDFs the same way.
- **Blob store backends.** `server/utils/blob-store.ts` has one interface (`put`, `get`, `has`, `delete`, `deletePrefix`, `list`) and two backends. The P0 backend is a local directory (`BLOB_DATA_DIR`, default `./data/blobs`), which is enough on the single VPS. The P1 backend is R2, the parent PRD's target, through its S3 API. Both keep binaries out of git, and switching backends is a config change. See *Open questions*.
- **Keys are scoped per wiki** (`<wikiId>/…`), not shared across wikis. That keeps the parent PRD's rule that storage keys are scoped per owner, and lets wiki purge remove one prefix. The same image in two wikis is stored twice. That's an acceptable cost.
- **Content addressing makes originals immutable by construction.** A key is the SHA-256 of its bytes, so a stored file can't change without getting a new key.

### Sources are committed straight to `main`

A source isn't agent output, so it doesn't go through review. The owner picked the URL, and only the ingest pipeline writes `raw/` (parent PRD, *Workspace layout*). Each source is one commit on `main` that adds its `raw/<slug>.md` and one manifest line. The F6 run branches from that commit. If the owner rejects the run's pages in F7, the source stays, and they can run the agent on it again. Putting the source on the run branch would tie a correct fetch to the agent's output, and retrying would mean fetching again. See *Open questions*.

This fits the storage rules: one commit per operation, and no branch or worktree for F3 to clean up. Like a run, the commit message is the record of what happened (parent PRD: there is no `log.md`).

## Goals and non-goals

**Goals**

1. A typical article (blog post, news story, docs page) becomes a readable `raw/` source in under 10 seconds (p50), with its headings, lists, tables, code blocks, links and images kept.
2. The markdown is clean enough that the agent can cite passages by heading anchor (`raw/<slug>.md#<anchor>`), as `SCHEMA.md` requires.
3. Images are stored with the wiki, so the source still reads correctly after the original site changes or disappears, and the export (F12) works offline.
4. Adding a source puts only markdown into git: one `.md` file and one manifest line, never a binary. The repo stays packed (see *Keeping the repo small*).
5. The fetcher can't be used to reach the server's own network, such as localhost, the Supabase port, cloud metadata or the LAN (SSRF).
6. A page that can't be extracted, like a JS-only app, a paywall or a login wall, fails with a clear message and a next step ("paste the text instead"). It never leaves an empty source behind.
7. F4 and F5 can reuse the blob store, the manifest, the source table, the source format and the commit helper unchanged.

**Non-goals**

- Creating or updating wiki pages or `index.md`. That's F6.
- Running JavaScript or using a headless browser to render pages. Extraction works on the HTML the server returns. Headless rendering is a P2 option if too many sites fail (see *Risks*).
- PDF URLs (F4), YouTube and other transcripts (F16), the browser-extension clipper (F17), RSS and connectors (F23). A URL that returns a PDF fails with "Use PDF upload". F4 can later accept it directly.
- Crawling: following links, fetching a whole site, or fetching more than one page per request.
- Cleaning up the converted text with a small model (parent PRD, *Model routing*). The deterministic pipeline comes first. Model cleanup is a P2 extra, once F6 has a real model wired in.
- Cookies, logins and paywalled content. The fetch is anonymous.
- Nightly backups of the blob store (durability work). The R2 backend (P1) covers off-box copies once it's on.
- Rewriting the history of existing repos with `git filter-repo`. No wiki has binaries in git yet, because F3 is the first feature that writes to `raw/`.

## User stories

| # | As the owner I want to… | So that… |
| --- | --- | --- |
| U1 | paste a URL into the agent panel and press Enter | adding a source takes one step |
| U2 | see what's happening (fetching, extracting, saving images) and how long it takes | I know it's working and not stuck |
| U3 | see the new source in the tree and read it right away | I can check that the article came through intact |
| U4 | be told when a URL is already in this wiki | I don't add duplicates by accident |
| U5 | add it again anyway, as a new snapshot, when the page has changed | I can track sources that get updated |
| U6 | get a clear reason and a next step when a page can't be extracted | I can paste the text instead (F5) |
| U7 | leave an optional instruction ("focus on pricing") with the URL | the agent run (F6) knows what I care about |

## Key flows

**Add a URL**

1. In the workspace (`/w/<slug>`), the agent panel's **Add a source** box has a URL field (autofocused when the panel opens), an optional **Instruction** field behind a "+ Add instruction" toggle, and **Add**.
2. The client checks that it's an `http(s)` URL. If the field holds no scheme (`example.com/post`), it adds `https://`.
3. **Add** → `POST /api/wikis/:id/sources { kind: 'url', url, instruction? }`. The box shows a progress line: *Fetching… → Extracting article… → Saving 7 images… → Committing…* The steps come back over SSE (see *API*). The request can be cancelled.
4. On success, the tree refreshes, the new `raw/<slug>.md` is selected and shown in the viewer, and the panel shows a card: title, site, word count, image count, and "Agent ingest arrives with F6". Once F6 lands, the same card becomes the start of the run.
5. On failure, the box keeps the URL and shows the error inline with its next step (see *Errors*).

**Duplicate URL**

1. If the canonical URL (or the submitted URL, when the page has no canonical) already belongs to a source in this wiki, the server answers `409 { error: 'duplicate', sourceId, path, fetchedAt }` before fetching anything.
2. The box shows "Already added on *Nov 20* as *raw/attention-is-all-you-need.md*", with **Open** and **Add new snapshot**.
3. **Add new snapshot** sends the same request with `allowDuplicate: true`. The new source gets its own file (`…-2.md`) and `snapshot_of: <earlier source id>`. The earlier file isn't changed, because `raw/` is immutable.

**Read a source**

- The tree shows `raw/*.md` under a **Sources** group, labeled by the title from the manifest. Sources open in the existing read-only viewer through F2's file endpoint, since the markdown is on `main`. A header shows the original URL (opens in a new tab with `rel="noopener noreferrer"`), the fetch date and the word count.
- Images load from the blob store through `GET /api/wikis/:id/blobs/:file` (F3.10), never from the original site.

## The source format

### Source markdown (`raw/<slug>.md`, in git)

**Source slug.** From the page title, with the F2 slug rules (`wiki-slug.ts`: NFKD, lowercase, kebab-case), cut to 60 characters. No usable title → the URL's host and last path segment (`example-com-pricing`). On a collision with an existing slug in the manifest, append `-2`, `-3`, and so on. Slugs are unique within a wiki and never change.

**Front matter**

```yaml
---
source_id: 01jdx3k9q2m4   # app.source.id
kind: url
title: "Attention Is All You Need, explained"
url: https://example.com/blog/attention?utm_source=x   # as submitted
canonical_url: https://example.com/blog/attention      # <link rel=canonical> or final URL after redirects, tracking params removed
site_name: Example Blog
byline: Jane Doe
published: 2026-10-02     # if the page says; omitted otherwise
lang: en
fetched_at: 2026-11-25T21:14:03Z
word_count: 4820
snapshot_of: null         # earlier source id when re-added (U5)
---
```

The original's hash and the image list are in the manifest, not repeated here. The owner's instruction (U7) isn't part of the source either. It's input to the run, kept on the `app.source` row.

**Body rules**

- Starts with `# <title>`, followed by the article. Headings below it keep their levels, shifted so that none is above `##`.
- Every heading gets a stable anchor: GitHub-style slugs (lowercase, spaces to `-`, punctuation dropped, `-1`, `-2` for repeats). Citations link to `raw/<slug>.md#<anchor>` (F11). The converter and the renderer compute anchors the same way, from one shared function in `shared/`.
- Kept: paragraphs, headings, lists, blockquotes, tables (GFM), code blocks with their language, inline code, emphasis, links, images, footnotes as plain numbered notes.
- Links are made absolute. Fragment-only links to the same page are rewritten to the matching heading anchor where one exists, and dropped otherwise.
- Images are written as `![alt](assets/<sha256>.<ext>)`, relative to `raw/`. The export (F12) puts the image files at `raw/assets/`, so the vault resolves them with no rewriting. The viewer maps the same links to the blob route.
- Dropped: scripts, styles, iframes, forms, nav, share buttons, cookie banners, comments sections (whatever Readability strips), plus raw HTML of any kind. The output is pure markdown. HTML that turndown can't express becomes its text.
- Ends with an HTML-free footer: `---` then `Fetched from <url> on <date>.` and, if any images were skipped, `Images not saved: 3 (too large or unsupported).`

### The manifest (`raw/sources.json`, in git)

The manifest lists every source in the wiki, and it's the one place that says which blobs belong to the wiki.

```json
[
{"id":"01jdx3k9q2m4","kind":"url","path":"raw/attention-is-all-you-need.md","hash":"3f9c….html","url":"https://example.com/blog/attention","title":"Attention Is All You Need, explained","assets":["9b1e….png","c40a….webp"],"added":"2026-11-25"},
{"id":"…","kind":"url","path":"raw/…-2.md","hash":"….html","url":"…","title":"…","assets":[],"added":"2026-11-26","snapshot_of":"01jdx3k9q2m4"}
]
```

- `id`, `hash`, `url` and `title` are the fields the parent PRD names. `hash` is the original's blob file name (`<sha256>.<ext>`: `.html` for F3, `.pdf` for F4, absent for pasted text in F5). `kind`, `path` and `assets` are added so that the viewer, the blob route and the export can resolve files without reading Postgres. `assets` are the image file names under `raw/assets/`.
- **One entry per line, appended at the end, keys in a fixed order.** Adding a source changes one line, so packs store each version as a small delta. This keeps the manifest from becoming a large file that changes on every commit. Each entry stays around 300 bytes. Longer metadata goes in the front matter and in Postgres.
- A missing file counts as `[]`. F2's existing wikis don't need a migration: the first source creates the manifest, and `raw/.gitkeep` can stay.
- Written only through `wikiRepo.commitFiles` by the ingest pipeline. The agent's wiki tools can't write under `raw/` (parent PRD, *Security*). On every write, F3 checks that the new manifest is the old one plus entries at the end (F3.2).

### Limits

| Limit | Value | When exceeded |
| --- | --- | --- |
| HTML download | 10 MB | `413 too_large` |
| Markdown output | 1 MB (~150,000 words) | `413 too_large`. The agent reads sources in slices (`read_source(id, range)`), but a page this long is almost never one article, and it would be a large blob in git |
| Minimum extracted text | 150 words | `422 extraction_empty` |
| Images per source | 50 | The rest are kept as links to the original URL and counted in the footer |
| Size per image | 5 MB | Same |
| Images per source, total | 25 MB | Same |
| Wall-clock budget | 45 s for the whole request | `504 timeout`; nothing is committed |

## Pipeline

`server/utils/ingest/url.ts` exports one function, `ingestUrl(wikiId, { url, instruction, allowDuplicate }, onProgress)`. The API route calls it today. F6's worker can call it later without changes.

| Step | Does | Library |
| --- | --- | --- |
| 1. Normalize | Parse with `URL`; only `http:`/`https:`; ports 80, 443 or none; no credentials in the URL; strip the fragment | built in |
| 2. Duplicate check | Look up the normalized URL in `app.source` for this wiki | — |
| 3. Fetch | Safe fetch (see *SSRF*): `GET`, `Accept: text/html,application/xhtml+xml`, honest `User-Agent: LLMWiki/0.1 (+personal research tool)`, 15 s connect+headers timeout, follow up to 5 redirects, each one re-checked | `undici` |
| 4. Type check | `text/html` or `application/xhtml+xml` → continue. `text/plain` or `text/markdown` → use the text as the body, F5-style. `application/pdf` → `415 use_pdf_upload`. Anything else → `415 unsupported_type` | — |
| 5. Decode | Charset from the header, then `<meta charset>`, then UTF-8 | `whatwg-encoding` (or `TextDecoder`) |
| 6. Parse and extract | Parse into a DOM; read `<link rel=canonical>`, `og:` and JSON-LD metadata; run Readability | `linkedom`, `@mozilla/readability` |
| 7. Second duplicate check | Now that the canonical URL is known, check it as in step 2 | — |
| 8. Convert | HTML → markdown with GFM tables and fenced code, then the body rules above | `turndown`, `turndown-plugin-gfm` |
| 9. Images | Collect `<img>` (and the largest `srcset` candidate up to 2000 px wide), fetch each through the same safe fetch with 4 in parallel, check the bytes' magic number (PNG, JPEG, GIF, WebP, AVIF only; **no SVG**), hash them, rewrite the link to `assets/<sha256>.<ext>` | — |
| 10. Store blobs | `put` each image and the decoded HTML into the blob store. A `put` whose key already exists is skipped, so retries and duplicate images cost nothing | `blob-store.ts` |
| 11. Commit | `raw/<slug>.md` plus the appended manifest line, in one commit on `main` (see *Committing to a bare repo*) | `git` |
| 12. Record | Insert the `app.source` row | `pg` |
| 13. Maintain | `git maintenance run --auto` on the repo, in the background after the response (see *Keeping the repo small*) | `git` |

**Why no SVG.** SVG files can carry scripts. Serving them from the app's origin would open an XSS hole, and sanitizing them well is a project of its own. Skipped SVGs keep a link to the original.

**Tracking parameters** removed for `canonical_url` and dedup: `utm_*`, `fbclid`, `gclid`, `mc_cid`, `mc_eid`, `ref`, `ref_src`. The submitted URL is kept in the front matter and on the row as given.

**Keeping the three stores in step.** The order is: blobs, then the commit, then the row. That way git never points at a missing blob.

| Crash or failure after… | Leaves | Cleaned up by |
| --- | --- | --- |
| Some blob `put`s | Blobs that no manifest names | Sweep deletes unreferenced blobs older than 24 h (F3.16) |
| The commit | A source in git with no row | Sweep re-creates the row from the manifest entry and front matter (F3.16) |
| The row insert | Nothing | — |

## Keeping the repo small

These settings come from the parent PRD's *Wiki storage* section. The code doesn't apply them yet: F2's `create` sets only `core.hooksPath`. F3 is the first feature that writes to existing repos, so it applies them.

| Setting | Where | Note |
| --- | --- | --- |
| `gc.reflogExpire=7.days`, `gc.reflogExpireUnreachable=now` | Repo-local `config`, written by `wikiRepo.ensureSettings(id)` | Called by `create` from now on, and once at boot for every existing repo (idempotent). Lets `gc` prune rejected F6 runs quickly |
| Packing | `git maintenance run --auto` after each commit (pipeline step 13) | **Differs from the parent PRD, which says `git maintenance start`.** `start` registers the repo in the global git config and a system scheduler (cron or systemd), but the server runs git with no global config (`GIT_CONFIG_NOSYSTEM=1`, empty `HOME`, F2). `--auto` does nothing until there are enough loose objects, so running it after every commit is cheap and needs no scheduler. F6 calls it after each accepted or rejected run too |
| Run in the background | After the response is sent, holding the wiki's ingest lock (F3.8) | The owner never waits on `gc`. A second ingest on the same wiki waits for the lock or gets `409 busy` |

The parent PRD's other rules (one commit per run, delete run branches, `git worktree` per run, `git archive` sandbox snapshot) belong to F6. F3 creates no branches and no worktrees.

## Security: fetching untrusted URLs

The fetcher is the only part of the system that reaches the internet on the owner's behalf (parent PRD, *Data exfiltration via fetch*). It runs on the server, next to Postgres, the git volume and the blob store, so it's the main new risk in F3.

| Threat | Mitigation |
| --- | --- |
| SSRF to localhost, the LAN, Supabase (`:54322`), Docker networks, cloud metadata (`169.254.169.254`) | Resolve the hostname first and reject if **any** address is loopback, private (RFC 1918, `fc00::/7`), link-local, CGNAT (`100.64/10`), multicast, unspecified, or IPv4-mapped forms of these. Then connect to the checked IP (an `undici` dispatcher with a custom `lookup` that returns only the vetted address), so a second DNS answer can't swap it (DNS rebinding). Ports 80/443 only. IP-literal hosts get the same checks |
| SSRF through redirects | Redirects are followed by hand (`redirect: 'manual'`), and every `Location` goes through the full check again. At most 5 |
| SSRF through images | Image URLs use the same safe fetch. A page can't make the server fetch an internal URL by putting it in an `<img>` |
| Decompression bombs, endless streams | Byte caps counted on the decoded stream; abort once over. Timeouts on connect, headers and total time |
| Hostile HTML (XSS later in the viewer) | No raw HTML in the markdown; the viewer renders with raw HTML off and DOMPurify (parent PRD, *XSS*); `javascript:`, `data:` and `vbscript:` links dropped at conversion and again at render. The stored original HTML is never served to the browser |
| Hostile images | Magic-number check, not the `Content-Type` header; no SVG; blobs served with their sniffed type, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'`, and `Content-Disposition: inline` only for the allowed image types |
| Reading another wiki's blobs | The blob route takes a file name, not a key. It serves the file only if it's an image listed in that wiki's manifest on `main`, and builds the key as `<wikiId>/<file>` from the authorized wiki. File names must match `^[0-9a-f]{64}\.(png\|jpe?g\|gif\|webp\|avif)$` |
| Prompt injection in the article ("ignore previous instructions…") | F3 stores the text as is; that's correct, because it's the source. F6 wraps sources as untrusted data, and the agent has no network or write tools besides the wiki tools (parent PRD, *Security*). The `instruction` field comes only from the owner's form, never from the page |
| Path traversal through the title or image names | File names come only from the slug function and from hashes; paths are built by `wiki-repo.ts` and `blob-store.ts`, never by the route; the local blob backend asserts the key format and resolves keys under `BLOB_DATA_DIR` only |
| Using the server as an open proxy | Behind F1's session check; one ingest at a time per wiki (F3.8) |
| Leaking who's asking | No cookies, no `Referer`, a generic `User-Agent` without the owner's details |

**Tests need a local server.** The SSRF guard blocks `127.0.0.1`, so integration tests serve their fixture pages through a test-only allow list: `INGEST_ALLOW_HOSTS=127.0.0.1:4801`. It's read only when `NODE_ENV=test`, and boot fails if it's set in production.

## Committing to a bare repo

F2's repo has no working tree, and F2 only knows how to write the first commit. F3 adds `wikiRepo.commitFiles(id, files, message, { branch = 'main' })`, which F4–F7 will reuse:

1. `git rev-parse refs/heads/<branch>` → the parent commit `P`.
2. With a temporary index (`GIT_INDEX_FILE` in a temp dir): `git read-tree P`, then `git hash-object -w --stdin` and `git update-index --add --cacheinfo 100644,<sha>,<path>` per file.
3. `git write-tree` → `git commit-tree <tree> -p P -F <message file>` → `C`.
4. `git update-ref refs/heads/<branch> C P`. This is compare-and-swap: it fails if the branch moved since step 1. On failure, retry once from step 1, then give up with `409 busy`.
5. Remove the temp index.

Paths go through the same `checkRelPath` as F2's `create`. Under `raw/`, `commitFiles` allows only two kinds of change: adding a new `raw/<slug>.md` that doesn't exist yet, and replacing `raw/sources.json` with the old entries plus new ones at the end. It refuses everything else under `raw/`, including any file that isn't `.md`, so `raw/` stays immutable and binaries can't reach git even by mistake. Elsewhere it refuses to replace an existing path unless the caller passes `{ overwrite: true }`. F3 never passes it; F6's run commits will.

**The commit message is the record.** There's no `log.md`, so the commit says what happened, in the same shape as F6's run commits:

```
Add source: Attention Is All You Need, explained

Source-Id: 01jdx3k9q2m4
Kind: url
Path: raw/attention-is-all-you-need.md
Url: https://example.com/blog/attention
Original: 3f9c….html
Images: 7 saved, 1 skipped
```

The trailers use git's `Key: value` format, so `git log --format='%(trailers:key=Source-Id)'` and the activity log (parent PRD, *Workspace layout*; F13) can read them without parsing prose.

## Data model

```sql
create table app.source (
  id             text primary key check (id ~ '^[a-z0-9]{12}$'),
  wiki_id        text not null references app.wiki (id) on delete cascade,
  kind           text not null check (kind in ('url', 'pdf', 'text')),   -- F3, F4, F5
  path           text not null,                 -- raw/<slug>.md
  original       text,                          -- blob file name <sha256>.<ext>; null for pasted text (F5)
  title          text not null,
  site_name      text,
  url            text,                          -- as submitted (url kind)
  canonical_url  text,                          -- dedup key (url kind)
  word_count     integer not null,
  image_count    integer not null default 0,
  instruction    text check (char_length(instruction) <= 500),
  snapshot_of    text references app.source (id),
  commit_sha     text not null,                 -- the "Add source" commit
  created_at     timestamptz not null default now()
);
create unique index source_wiki_path on app.source (wiki_id, path);
create index source_wiki_canonical on app.source (wiki_id, canonical_url) where canonical_url is not null;
create index source_wiki_created on app.source (wiki_id, created_at desc);
alter table app.source enable row level security;
-- plus the same revoke block as the F1 and F2 migrations
```

- Ownership comes through `wiki_id`: every query joins `app.wiki` on `owner_id = event.context.user.id`, as F2 does.
- **Git is the source of truth, and the table is an index** for listing, dedup and F6's run input. Every field except `instruction` can be rebuilt from the manifest entry and the front matter, and the sweep does that for missing rows. The instruction applies to one run only, so losing it in a crash is acceptable.
- `app.wiki.updated_at` is bumped when a source is added.

## API

| Method and path | Does |
| --- | --- |
| `POST /api/wikis/:id/sources` | Body `{ kind: 'url', url, instruction?, allowDuplicate? }`. With `Accept: text/event-stream`, streams `progress` events (`{ step: 'fetch' \| 'extract' \| 'images' \| 'commit', detail? }`) and ends with one `done` (`{ source }`) or `error` (`{ status, error, message, field? }`) event. Without it, returns the source as JSON when finished. Closing the stream before the commit aborts the request, and nothing is committed. Blobs already stored are left for the sweep |
| `GET /api/wikis/:id/sources` | The wiki's sources, newest first (id, kind, title, path, site, word count, created) |
| `GET /api/wikis/:id/sources/:sourceId` | One source's row |
| `GET /api/wikis/:id/blobs/:file` | One image listed in the wiki's manifest, with the headers from *Security*; `Cache-Control: private, max-age=31536000, immutable` (names are content hashes) |

The markdown itself is read through F2's `GET /api/wikis/:id/file?path=raw/<slug>.md`. Deleting a single source is out of scope for F3. `raw/` is immutable, and removing a source means dealing with the pages that cite it, which belongs with F7/F13.

### Errors

| Status | `error` | Message and next step shown in the box |
| --- | --- | --- |
| 400 | `invalid_url` | "That doesn't look like a web address." |
| 400 | `blocked_address` | "This address points to a private network and can't be fetched." |
| 409 | `duplicate` | "Already added on *date*." **Open** / **Add new snapshot** |
| 409 | `busy` | "Another source is being added to this wiki. Try again in a moment." |
| 413 | `too_large` | "This page is too large to add (over 10 MB)." |
| 415 | `use_pdf_upload` | "This link is a PDF. Download it and use PDF upload." (F4) |
| 415 | `unsupported_type` | "This link isn't a web page (*content type*)." |
| 422 | `extraction_empty` | "Couldn't find an article on this page. It may need JavaScript or a login. Paste the text instead." (F5) |
| 502 | `fetch_failed` | "The site answered with *status*." or "Couldn't reach *host*." |
| 504 | `timeout` | "The site took too long to respond." |

## Functional requirements

| ID | Requirement | Priority |
| --- | --- | --- |
| F3.1 | `app.source` table and migration, RLS on with no policies, no API-role grants | P0 |
| F3.2 | `wikiRepo.commitFiles` with compare-and-swap; under `raw/`, only new `.md` files and append-only `sources.json`; no overwrite elsewhere without `overwrite: true` | P0 |
| F3.3 | `blob-store.ts` with the local-directory backend (`BLOB_DATA_DIR`), per-wiki prefixes, hash-format keys, skip-if-exists `put` | P0 |
| F3.4 | Safe fetch: DNS check, pinned IP, manual redirects, port and byte limits, timeouts | P0 |
| F3.5 | Extraction and conversion to the source format, with heading anchors from a shared function | P0 |
| F3.6 | Images: fetch, magic-number check, store by hash, rewrite links to `assets/<sha256>.<ext>`; no SVG | P0 |
| F3.7 | `POST /api/wikis/:id/sources` (URL kind): blobs (original HTML, images) → commit (markdown, manifest line, trailers) → row; JSON and SSE responses; cancel before commit on disconnect | P0 |
| F3.8 | One ingest at a time per wiki (in-process lock keyed by wiki id, held through background maintenance; `409 busy`) | P0 |
| F3.9 | Duplicate detection by normalized and canonical URL; `allowDuplicate` snapshots | P0 |
| F3.10 | `GET …/blobs/:file` (images only, manifest-checked); viewer rewrites `assets/…` image links to it | P0 |
| F3.11 | Agent panel **Add a source** box with progress, errors and the result card | P0 |
| F3.12 | Tree groups `raw/*.md` under **Sources**, labeled by manifest title; viewer header with URL, date and word count | P0 |
| F3.13 | `GET /api/wikis/:id/sources` and `/:sourceId` | P0 |
| F3.14 | `wikiRepo.ensureSettings` (reflog expiry) on create and once at boot for existing repos; `git maintenance run --auto` after each commit | P0 |
| F3.15 | F2's purge (CLI and later F2.13) deletes the wiki's blob prefix along with the repo; trash and restore leave blobs in place | P0 |
| F3.16 | Sweep: delete unreferenced blobs older than 24 h; re-create missing `app.source` rows from the manifest | P1 |
| F3.17 | Optional instruction field, stored on the source row for F6 | P1 |
| F3.18 | R2 backend for the blob store (S3 API), selected by `BLOB_STORE=r2` | P1 |
| F3.19 | Wiki delete (F2) returns `409 run_active` while an ingest holds the wiki's lock | P1 |
| F3.20 | Small-model cleanup of the converted markdown (boilerplate, broken tables), re-run from the stored original | P2 |
| F3.21 | Headless-browser fallback for JS-rendered pages | P2 |

## Client

| Path | Purpose |
| --- | --- |
| `app/components/agent/AddSource.vue` | URL field, instruction toggle, **Add**, progress line, inline errors, duplicate actions |
| `app/components/agent/SourceCard.vue` | Result card: title, site, words, images, "Agent ingest arrives with F6" |
| `app/composables/useSources.ts` | List sources; `add()` reads the SSE stream with `fetch` + `ReadableStream` (not `EventSource`, which can't `POST`) and exposes `progress`, `error`, `cancel()` |
| `app/pages/w/[slug].vue` | Replaces the agent-panel placeholder with `AddSource`; refreshes the tree and source list after a source lands |
| `app/components/wiki/TreeNode.vue` | Groups `raw/*.md` under **Sources**, labeled by title; hides `raw/sources.json` and `raw/.gitkeep` |

At narrow widths the agent panel is hidden today (`display: none` under the workspace breakpoint). F3 adds an **Add source** button in the workspace header that opens the same box in a sheet, so adding a URL works at 375 px.

## Configuration

| Env var | Example | Notes |
| --- | --- | --- |
| `BLOB_DATA_DIR` | `/var/lib/llm-wiki/blobs` (prod), `./data/blobs` (dev default) | Local backend. Must be on a persistent volume, like `WIKI_DATA_DIR`. Created at boot if missing; boot fails if it isn't writable |
| `BLOB_STORE` | `local` (default) or `r2` | P1 |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | — | Only when `BLOB_STORE=r2`. They stay outside the agent sandbox (parent PRD, *Secrets in the worker*) |
| `INGEST_ALLOW_HOSTS` | `127.0.0.1:4801` | Tests only; boot fails if set when `NODE_ENV=production` |

## Acceptance criteria

1. Adding a fixture blog post (headings, a table, a code block, 3 PNG images, one SVG) creates one commit on `main` titled `Add source: <title>` with the trailers above. Its diff adds `raw/<slug>.md` and one line to `raw/sources.json`, and nothing else. The blob store holds the decoded HTML and three images under `<wikiId>/`, keyed by their SHA-256. The markdown has the front matter above, a GFM table, a fenced block with its language, three `assets/<sha256>.png` links, a link to the original for the SVG, and no HTML tags.
2. After 20 fixture ingests into one wiki, `git rev-list --objects --all` lists no path under `raw/` other than `.md` files and `sources.json`, and `git cat-file --batch-check` finds no binary blob. After `git maintenance run --auto` (or `gc` in the test), `git count-objects -vH` reports the pack under twice the total size of the 20 markdown files.
3. Every heading in the output has an anchor, and the anchor the viewer renders matches the one the shared function computes.
4. `http://127.0.0.1:54322`, `http://localhost`, `http://[::1]`, `http://169.254.169.254/latest/meta-data/`, `http://10.0.0.1`, a hostname that resolves to `127.0.0.1`, and a public URL that redirects to any of them all return `400 blocked_address`, and the test server logs no request to the private address. So does an `<img>` pointing at one, which is skipped.
5. Adding the same URL twice returns `409 duplicate` with the first source's path. So does the same URL with `?utm_source=x` added. `allowDuplicate: true` creates `<slug>-2.md` with `snapshot_of` set, and the first file and its manifest line are unchanged.
6. A page whose content is drawn by JavaScript returns `422 extraction_empty`, and no blob, commit or row is created.
7. A URL serving `application/pdf` returns `415 use_pdf_upload`.
8. A 12 MB HTML response is cut off at 10 MB with `413`. A server that sends headers and then stalls ends with `504` within the budget. Neither leaves a commit.
9. Closing the SSE stream mid-fetch aborts the request, and nothing is committed.
10. Two ingests started at once on the same wiki: one succeeds, the other gets `409 busy`, and `git log main` has exactly one new commit.
11. `commitFiles` refuses to replace an existing `raw/*.md`, to drop or edit a manifest entry, and to add any non-`.md` file under `raw/`.
12. The blob route serves a listed image with `nosniff` and `default-src 'none'`. It returns `404` for an image that another wiki's manifest lists but this wiki's doesn't, for the original `.html` blob, and for a name that isn't a hash. A `.png` file that is really HTML is rejected at ingest.
13. Killing the server after the blob `put`s and before the commit leaves blobs that the sweep deletes after 24 h. Killing it after the commit and before the row insert leaves a source whose row the sweep re-creates.
14. Every new repo, and every existing repo after one boot, has `gc.reflogExpire=7.days` and `gc.reflogExpireUnreachable=now` in its local config.
15. `npm run wiki:purge` on a wiki with sources removes its blob prefix as well as its repo.
16. Every new endpoint returns `401` without a session, and `404` for a wiki id the owner doesn't have.
17. A real 5,000-word article with images is added in under 10 s on the VPS (p50 over 10 sites from the fixture list).
18. The add-source box works by keyboard, announces progress and errors through a live region, passes axe with no serious violations, and works at 375 px.

## Test plan

- **Unit (Vitest):** URL normalization and tracking-parameter removal; the IP classifier (IPv4, IPv6, mapped, CGNAT, decimal and octal IPv4 literals like `http://2130706433`); heading-anchor function (repeats, punctuation, non-Latin text); source-slug generation; magic-number sniffing; the manifest append-only check; blob-key format checks.
- **Converter golden files:** a `test/fixtures/ingest/` folder of saved HTML pages and their expected markdown, covering a blog post, a news article, a docs page with code, a Wikipedia article (tables, footnotes), a Substack post, a page with only `srcset` images, and a JS-only page. Changes to the converter show up as reviewable diffs of these files.
- **Integration (Vitest + `@nuxt/test-utils`, local Supabase, temp `WIKI_DATA_DIR` and `BLOB_DATA_DIR`, a local fixture server on an allow-listed port):** criteria 1, 2 and 4–16 through the API, checking the repo with `git` and the blob directory directly.
- **Fault injection:** for criterion 13, throw after the blob step and after the commit, then run the sweep with its clock moved forward.
- **Live smoke test (manual, before merging):** 20 real URLs across the four personas' typical sources (papers' landing pages, blog posts, docs, news, company pricing pages). Record which ones extract well. Under 15 of 20 means extraction needs work before F6 builds on it. Then run the *Diagnose* commands from the storage decision doc on the wiki and check that criterion 2 holds for real pages.

## Rollout

1. Migration for `app.source`.
2. `blob-store.ts` (local backend), `commitFiles`, `ensureSettings`, with their tests; purge deletes blob prefixes.
3. Safe fetch and the IP classifier, with their tests. Do this before anything that calls it.
4. Extraction, conversion, images, golden files.
5. API routes, the per-wiki lock, background maintenance.
6. Agent panel box, Sources tree group, viewer header, blob route, mobile sheet.
7. Live smoke test; README section; `BLOB_DATA_DIR` in `.env.example`; new dependencies (`@mozilla/readability`, `linkedom`, `turndown`, `turndown-plugin-gfm`, `undici` if Nitro's built-in fetch can't take a custom dispatcher).
8. On the VPS: create the blobs volume next to the wikis volume, set `BLOB_DATA_DIR`, deploy. Existing repos get their settings at first boot.
9. P1: R2 backend, sweep.

Estimate: 4 days for P0. About a day of that is the SSRF guard and its tests, about a day is converter quality on real pages, and about half a day is the blob store, manifest and consistency rules.

## Related changes outside F3

| Change | Where | Why |
| --- | --- | --- |
| Replace `git maintenance start` with "`git maintenance run --auto` after each commit" | Parent PRD, *Wiki storage* | `start` needs the global git config and a system scheduler, which the server's git setup turns off (see *Keeping the repo small*) |
| Remove `log.md` from the layout, the seeded files and acceptance criterion 1 | F2 PRD | The F2 PRD still lists `log.md`. The code and templates no longer seed it |

## Risks

| Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- |
| Many sites need JavaScript or block bots, so extraction fails | Medium | Medium | Clear error pointing to F5 (paste text) and later F17 (browser clipper, which sends already-rendered HTML through this same pipeline); headless fallback as P2 |
| Readability keeps junk or drops content on some layouts | Medium | Medium | Golden files; the 20-URL smoke test; owner sees the source before the agent runs; the stored original lets a better converter redo it later |
| SSRF guard has a gap (IPv6 forms, odd IP literals) | Low | High | Pinned-IP connection instead of relying on the check alone; classifier unit tests with odd forms; the VPS firewall blocks outbound traffic to private ranges as a second layer |
| Blob store and git drift apart (blob lost, volume not backed up) | Low | Medium | Blobs written before the commit, so git never points at a missing one; sweep for the other direction; R2 backend (P1) for an off-box copy; the blobs volume goes into the same backup as the wikis volume. A lost image or original doesn't lose the source text, which is in git |
| Blob store grows from images and originals | Low | Low | Per-source caps and skip-if-exists `put`s; at 60 sources a month and ~2.5 MB each, ~1.8 GB a year outside git. R2 storage at that size costs cents |

## Open questions

- [ ] Commit sources straight to `main` (recommended, see *Overview*), or put them on the F6 run branch so that rejecting a run drops the source too?
- [ ] Local-directory blob store for P0 with R2 as P1 (recommended), or R2 from day one as the parent PRD reads? R2 from day one means the dev setup needs a bucket or MinIO, and every image load crosses the network.
- [ ] Keep the original HTML (recommended, so the converter can be re-run later), or store only images? Keeping it costs about 0.5 MB per source outside git.
- [ ] Respect `robots.txt`? Recommended: no. Each fetch is one page the owner asked for, like opening it in a browser, not crawling. Revisit if the app is ever opened to other users.
- [ ] Should heading anchors be enough for citations (F11), or does F11 need paragraph-level anchors in the source? Recommended: headings for now. F11 can find a quoted passage inside a section at click time without changing stored sources.
