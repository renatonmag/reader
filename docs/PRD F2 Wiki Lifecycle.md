# PRD: F2 Wiki Lifecycle (create, rename, delete, templates)

Nov 25, 2026 · @Renato Magalhães · Parent: [PRD LLM Wiki Agent](./PRD%20LLM%20Wiki%20Agent.md) · Depends on: [F1 Single-User Login](./PRD%20F1%20Single-User%20Login.md) · Priority: P0

## Overview

F2 introduces the wiki itself. Today the app has no notion of a wiki: notes live in per-device IndexedDB "bundles" and chats in `localStorage`. After F2, the owner can create a wiki from a template, rename it, and delete it, and each wiki exists on the server as a git repository with the standard layout from the parent PRD (`raw/`, `wiki/`, `index.md`, `log.md`, `SCHEMA.md`).

Every later feature builds on what F2 creates: ingest (F3–F6) writes into the repo, review (F7) works on its branches, the reader (F8) renders it, export (F12) zips it.

> **Storage replaced (Nov 27, 2026).** [Wiki Storage Without Git](./PRD%20Wiki%20Storage%20Without%20Git.md) replaced the git repos below with a plain folder per wiki at `<WIKI_DATA_DIR>/<id>/`, written only through the wiki library in `server/lib/wiki/`, with an activity log and a lease in Postgres. `wiki-repo.ts` is gone. The lifecycle (create, rename, delete, trash, restore, purge, slugs, templates) works as described here; wherever this PRD says repo, commit or git, read wiki folder, change and activity log.

**Storage decision (resolves the parent PRD's first open question).** Each wiki is a **bare git repo on a server volume**, and its metadata is a row in Postgres.

| Concern | Lives in | Why |
| --- | --- | --- |
| Name, slug, template, timestamps, deleted flag | Postgres `app.wiki` | Listing and renaming are cheap queries; no repo access |
| Page content, history, branches | Bare git repo `<WIKI_DATA_DIR>/<id>.git` | Runs are branches, changesets are commits, revert is `git revert` (parent PRD, *Run*); export is a checkout |
| Identity linking the two | `wiki.id` (server-generated, immutable) | The repo path never depends on user input, so rename never touches disk |

Versioned rows in Postgres with a git-compatible export were the alternative. They'd mean reimplementing diff, branch and merge, which the run/changeset model (F6, F7, F13) needs from day one. R2 mirroring and nightly backups belong to the durability work, not F2.

## Goals and non-goals

**Goals**

1. The owner creates a wiki in under 10 seconds: a name, a template, and one click.
2. A new wiki is a valid repo whose first commit on `main` holds the template's files, so F3–F8 can assume the layout exists.
3. Renaming changes only the display name and URL. It never rewrites history or files.
4. Deleting needs a deliberate confirmation and can be undone from the server for 30 days.
5. The repo path can't be influenced by user input (no path traversal through names).

**Non-goals**

- Rendering pages, wikilinks, backlinks, search (F8). F2 shows the page tree and the welcome page as plain rendered markdown only.
- Editing `SCHEMA.md` with guidance or switching a wiki's template later (F15). The file can still be edited through F9 once it exists.
- Importing an Obsidian vault or the existing IndexedDB bundles (F25).
- Migrating the PDF reader's `localStorage` chats to the server. F1 deferred this to F2. F2 recommends deferring it again: the PDF reader stays a per-device prototype at `/reader` until ingest (F3–F6) replaces it. See *Open questions*.
- R2 mirroring, backups, sharing (F19), multi-user ownership (F22).

## User stories

| # | As the owner I want to… | So that… |
| --- | --- | --- |
| U1 | see all my wikis on the home page, most recently updated first | I can jump back into one |
| U2 | create a wiki by naming it and picking a template | the agent knows what kind of pages to write |
| U3 | preview what a template sets up before I pick it | I choose the right one |
| U4 | land in the new wiki's workspace with a welcome page | I know what to do next (add a source) |
| U5 | rename a wiki | the name keeps up with what it's really about |
| U6 | delete a wiki I no longer need, without being able to do it by accident | a misclick never costs me a wiki |
| U7 | get a deleted wiki back for a while | I can recover from a bad decision |

## Key flows

**Create a wiki**

1. Home (`/`) → **New wiki** opens a dialog: name field (autofocused), template picker (five cards), **Create**.
2. Each template card shows its name, a one-line description, and on hover/focus the page types its `SCHEMA.md` defines.
3. **Create** → `POST /api/wikis`. The button shows a spinner, and the dialog stays open on error with the message inline.
4. Success → navigate to `/w/<slug>`. The workspace opens with the welcome page selected.

**Rename**

1. Workspace header or home card menu → **Rename** → inline field with the current name selected.
2. Enter saves (`PATCH /api/wikis/:id`), Escape cancels. The slug is recomputed. If the URL changed, the client replaces the route without adding a history entry.
3. Old slugs redirect to the new one (F2.12, P1). Without it, an old bookmark shows "Wiki not found" with a link home.

**Delete**

1. Card menu or workspace settings → **Delete wiki…** → dialog: "This removes *Name* and all its sources and pages. Type the wiki's name to confirm."
2. **Delete** stays disabled until the typed text matches the name exactly (trimmed, case-sensitive).
3. `DELETE /api/wikis/:id` with `{ confirmName }`. The server checks the name again, sets `deleted_at`, and moves the repo to `<WIKI_DATA_DIR>/.trash/`.
4. Navigate home with a toast: "Deleted *Name*. It can be restored from the server for 30 days."

**Restore (server shell, P0; UI is P1)**

- `npm run wiki:restore -- <id or slug>` moves the repo back and clears `deleted_at`. If the slug is taken by now, it gets a `-2` suffix.
- `npm run wiki:purge` permanently removes trashed wikis older than 30 days. Run it by hand or from cron until pg-boss exists, then it becomes a scheduled job.

## Templates

The parent PRD names five templates. Each one is a folder in the codebase with a manifest and the files to seed.

| ID | Name | For | `SCHEMA.md` page types |
| --- | --- | --- | --- |
| `research` | Research topic | Researcher | `concept`, `entity` (person, org), `paper`, `claim`, `open-question` |
| `learning` | Learning notes | Learner | `concept`, `technique`, `example`, `misconception`, `source-summary` |
| `market` | Market brief | Founder / PM | `company`, `product`, `pricing`, `trend`, `customer-segment` |
| `project` | Project context | AI power user | `component`, `decision`, `glossary-term`, `how-to`, `open-issue` |
| `blank` | Blank | Anyone | `page` only; minimal rules |

**Files seeded by every template**

| Path | Contents |
| --- | --- |
| `SCHEMA.md` | Page types, naming rules (kebab-case slugs), tone, citation rule ("every factual sentence links to a file in `raw/`"), front matter fields (`type`, `sources`, `updated`, `confidence`) |
| `index.md` | Heading and an empty table of contents, in the format `update_index` will write |
| `log.md` | One entry: date, "Created from template *Name*" |
| `wiki/welcome.md` | What this wiki is for and how to add a first source. Front matter `type: guide`, no sources (the one page exempt from the citation rule; lint (F14) skips it) |
| `raw/.gitkeep` | Keeps the empty folder in git |

**Codebase layout.** `server/templates/<id>/template.json` holds `{ id, name, description, pageTypes[] }`. The files to seed sit next to it, under the same paths they get in the wiki. Files may use two placeholders, `{{wikiName}}` and `{{createdDate}}`, replaced once at creation. A rename doesn't rewrite them, because changing files is the agent's or the editor's job, through a commit.

**Template quality matters more than template count.** `SCHEMA.md` steers every ingest, so the four non-blank schemas are the main deliverable of F2 after the plumbing. Each one stays under ~150 lines so it's cheap to cache (parent PRD, *Cost levers*).

## Functional requirements

| ID | Requirement | Priority |
| --- | --- | --- |
| F2.1 | `app.wiki` table and migration (see *Data model*), RLS on with no policies, no grants for `anon`/`authenticated` | P0 |
| F2.2 | `GET /api/templates`: id, name, description, page types for every template | P0 |
| F2.3 | `GET /api/wikis`: the owner's non-deleted wikis, newest `updated_at` first | P0 |
| F2.4 | `POST /api/wikis { name, template }`: validates, creates the repo with the initial commit, inserts the row, returns the wiki | P0 |
| F2.5 | `PATCH /api/wikis/:id { name }`: renames and recomputes the slug | P0 |
| F2.6 | `DELETE /api/wikis/:id { confirmName }`: soft-deletes and moves the repo to trash | P0 |
| F2.7 | `GET /api/wikis/by-slug/:slug` and `GET /api/wikis/:id/tree`: wiki metadata and the file tree of `main` (paths only) | P0 |
| F2.8 | Home page: wiki cards (name, template, page count, last updated), empty state with **New wiki** | P0 |
| F2.9 | Create dialog with template picker; rename inline; delete dialog with typed confirmation | P0 |
| F2.10 | Workspace route `/w/[slug]`: three-column shell (page tree, reader, agent panel placeholder); tree from F2.7; welcome page shown as rendered markdown | P0 |
| F2.11 | CLI `wiki:restore` and `wiki:purge` | P0 |
| F2.12 | Old-slug redirects (`previous_slugs`) | P1 |
| F2.13 | Trash view in Settings with Restore and Delete permanently | P1 |
| F2.14 | Startup sweep: removes leftover `*.tmp` repos, logs repos with no row and rows with no repo | P1 |

## Technical design

### Data model

```sql
create table app.wiki (
  id             text primary key,                 -- 12 chars [a-z0-9], server-generated
  owner_id       text not null references app."user"(id) on delete cascade,
  name           text not null check (char_length(name) between 1 and 80),
  slug           text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 60),
  template       text not null,
  previous_slugs text[] not null default '{}',     -- F2.12
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  deleted_at     timestamptz
);
create unique index wiki_owner_slug_live on app.wiki (owner_id, slug) where deleted_at is null;
create index wiki_owner_updated on app.wiki (owner_id, updated_at desc) where deleted_at is null;
alter table app.wiki enable row level security;
-- plus the same revoke block as the F1 migration
```

- `updated_at` is bumped by rename now, and later by every accepted changeset (F7).
- `owner_id` exists even with one user. Every query filters on `event.context.user.id`, so F22 doesn't need a data migration.
- Page count on the home cards comes from the tree endpoint's cached result, not a column. Add a column later only if the home page gets slow.

### Validation

- **Name:** trimmed, 1–80 characters, no control characters. Names are not unique; slugs are.
- **Slug:** NFKD-normalize, strip diacritics, lowercase, runs of non-`[a-z0-9]` become `-`, trim dashes, cut to 60 characters. Empty result (for example, a name of only emoji) → `wiki`. On a collision with a live wiki, append `-2`, `-3`, and so on. Reserved: `new`, `settings`, `api`.
- **Template:** must be a known template id.
- **Limit:** 20 live wikis (parent PRD, *Scale*). The 21st create returns `409 { error: 'wiki_limit' }`.
- Request bodies are validated with `zod` (added as a direct dependency). Errors return `400 { error, field }`.

### Repo operations (`server/utils/wiki-repo.ts`)

One module owns everything on disk. Routes never build paths themselves.

| Function | Does |
| --- | --- |
| `repoPath(id)` | Asserts `id` matches `^[a-z0-9]{12}$`, returns `path.join(WIKI_DATA_DIR, id + '.git')` |
| `createRepo(id, files, message)` | `git init --bare <id>.git.tmp`, writes the initial commit with plumbing (below), renames `.tmp` → `.git` |
| `listTree(id, ref = 'main')` | `git ls-tree -r --name-only main` |
| `readFile(id, path, ref = 'main')` | `git show main:<path>` (path validated against the tree first) |
| `trashRepo(id)` / `restoreRepo(id)` | `rename` into / out of `<WIKI_DATA_DIR>/.trash/<id>-<unix-ts>.git` |
| `purgeRepo(trashedPath)` | `rm -r`, only for paths under `.trash/` |

**Initial commit without a working tree.** `git hash-object -w --stdin` per file, `git mktree` for each directory bottom-up, `git commit-tree` with message `Create wiki from template <name>`, then `git update-ref refs/heads/main` and `git symbolic-ref HEAD refs/heads/main`. No temp checkout, nothing to clean up on failure except the `.tmp` dir.

- Git runs through `execFile` (no shell) with `GIT_CONFIG_NOSYSTEM=1` and `HOME` pointed at an empty dir, so no user or system config applies. Author and committer are `LLM Wiki <wiki@localhost>`, with `GIT_AUTHOR_DATE` set explicitly.
- `isomorphic-git` is the fallback if the deploy target has no `git` binary. The VPS will, so it isn't needed now.

### Create, rename, delete: keeping Postgres and disk consistent

| Operation | Order | On failure |
| --- | --- | --- |
| Create | Generate id → `createRepo` → `insert` row | Insert fails → remove the repo. Crash between the two → orphan repo, logged by the sweep (F2.14) |
| Rename | `update` row only | Nothing on disk to undo |
| Delete | `update deleted_at` → `trashRepo` | Move fails → clear `deleted_at` again and return `500` |
| Restore (CLI) | `restoreRepo` → clear `deleted_at`, re-slug if taken | Reported by the CLI |

The disk step and the row update are not one transaction. With one user and one process, the orphan sweep is enough, without a two-phase scheme.

**Runs and deletes.** F6 adds agent runs that hold a wiki's repo. F2 defines the rule now: `DELETE` and restore return `409 { error: 'run_active' }` while a run is active for that wiki. Until F6, there is nothing to check.

### Client

| Path | Purpose |
| --- | --- |
| `app/pages/index.vue` | Becomes the wiki home (F2.8). The current PDF reader moves to `app/pages/reader.vue` unchanged |
| `app/pages/w/[slug].vue` | Workspace shell (F2.10) |
| `app/components/wiki/NewWikiDialog.vue`, `DeleteWikiDialog.vue`, `WikiCard.vue`, `TemplatePicker.vue` | F2.9, with shadcn-vue `Dialog`, `Card`, `Input`, `Button`, `DropdownMenu` |
| `app/composables/useWikis.ts` | List, create, rename, delete through `$fetch`, with state shared by `useState` |
| Page tree | Reuses `BundleTreeNode.vue`, fed by `GET /api/wikis/:id/tree` |

The workspace's center column renders the selected file read-only, with markdown-it set to raw HTML disabled (parent PRD, *Security*). F8 replaces it with the full reader. The agent panel is an empty column with "Add a source: coming with F3–F6".

### Configuration

| Env var | Example | Notes |
| --- | --- | --- |
| `WIKI_DATA_DIR` | `/var/lib/llm-wiki/wikis` (prod), `./data/wikis` (dev default) | Must be on a persistent volume. Created at boot if missing. `./data/` is gitignored |

Boot fails fast if `git --version` fails or `WIKI_DATA_DIR` isn't writable.

## Security considerations

| Threat | Mitigation |
| --- | --- |
| Path traversal through a wiki name | Disk paths use only the server-generated id; `repoPath` asserts its format; names and slugs never reach the filesystem |
| Path traversal through `readFile` | Path must appear in `listTree` output for that ref; passed to git after `--` |
| Command injection into git | `execFile` with argument arrays, no shell; no user input in refs or options |
| Hostile git config or hooks | Bare repos created by the server; `GIT_CONFIG_NOSYSTEM=1`, empty `HOME`; hooks dir never populated; `core.hooksPath=/dev/null` set at init |
| Accessing another owner's wiki (future F22) | Every query filters on `owner_id = event.context.user.id`; unknown or foreign ids return `404`, never `403` |
| Accidental deletion | Typed-name confirmation in the UI, checked again on the server; 30-day trash |
| XSS in template or welcome-page markdown | Same renderer settings as F8: raw HTML off, DOMPurify, `javascript:`/`data:` links blocked |
| Unauthenticated access | All routes are under `/api/`, so F1's middleware returns `401` with no change |

## Acceptance criteria

1. `POST /api/wikis { name: "Rust async", template: "research" }` returns the wiki with slug `rust-async`. The repo exists at `<WIKI_DATA_DIR>/<id>.git`, and `git log main` shows exactly one commit containing `SCHEMA.md`, `index.md`, `log.md`, `wiki/welcome.md` and `raw/.gitkeep`.
2. Creating a second wiki named "Rust async" gives slug `rust-async-2`. A name of `../../etc` gives a slug of `etc`, and nothing is written outside `WIKI_DATA_DIR`.
3. With 20 live wikis, the 21st create returns `409 wiki_limit`.
4. Renaming updates the name and slug, the repo directory and `git log` are unchanged, and the client lands on the new URL.
5. `DELETE` with a wrong `confirmName` returns `400` and changes nothing. With the right name, the wiki leaves `GET /api/wikis`, its repo is under `.trash/`, and `/w/<slug>` shows "Wiki not found".
6. `npm run wiki:restore -- <id>` brings the wiki back with its full history.
7. Killing the server between repo creation and row insert leaves no `.tmp` dir after restart (F2.14) and no row pointing at a missing repo.
8. Every endpoint returns `401` without a session.
9. Home, create dialog and delete dialog pass axe with no serious violations, work by keyboard only, and fit at 375 px.

## Test plan

- **Unit (Vitest):** slug generation (diacritics, emoji, collisions, reserved words, 60-character cut); template placeholder substitution; `repoPath` rejecting bad ids.
- **Integration (Vitest + `@nuxt/test-utils`, local Supabase, temp `WIKI_DATA_DIR`):** criteria 1–6 and 8 through the API, checking the repo with `git` directly.
- **Fault injection:** make the insert throw after `createRepo` and assert the repo is removed; simulate a crash and run the sweep for criterion 7.
- **Manual:** create one wiki from each template and read the seeded `SCHEMA.md` critically. These files are the real product of F2.

## Rollout

1. Migration for `app.wiki`; `WIKI_DATA_DIR` in `.env.example`.
2. `wiki-repo.ts` and the five templates.
3. API routes and CLI scripts.
4. Move the PDF reader to `/reader`; build home, dialogs and workspace shell.
5. On the VPS: create the volume, set `WIKI_DATA_DIR`, check that `git` is installed, deploy.

Estimate: 2–3 days for P0 (about half a day of it writing the four schemas), plus half a day for P1.

## Open questions

- [ ] Keep the PDF reader prototype at `/reader` with its per-device chats, or drop it once F3–F6 land? Recommended: keep it at `/reader` until F4 (PDF ingest) covers its use, then remove it, along with the `localStorage` chats.
- [ ] Should a wiki's template be shown anywhere after creation? It's only stored for analytics and for F15's "reset schema to template". Recommended: show it on the home card, nowhere else.
- [ ] 30-day trash, or delete immediately as the parent PRD's *Privacy* section implies ("delete … permanently")? Recommended: trash, plus **Delete permanently** in F2.13 for when you mean it.
- [ ] Should `wiki/welcome.md` be deleted automatically by the first ingest, or stay until the owner removes it? Recommended: the first ingest's changeset proposes deleting it, so the owner decides in review.
