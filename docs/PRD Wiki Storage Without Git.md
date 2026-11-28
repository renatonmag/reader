# PRD: Wiki Storage Without Git

Nov 26, 2026 · @Renato Magalhães · Parent: [PRD LLM Wiki Agent](./PRD%20LLM%20Wiki%20Agent.md) · Replaces: the storage decision in [F2 Wiki Lifecycle](./PRD%20F2%20Wiki%20Lifecycle.md) · Affects: F3, F4, F5, F6, F7, F12, F13 · Priority: P0, before F5

## Overview

Each wiki is a bare git repo today (F2). Sources are commits (F3, F4), and the roadmap uses git for agent runs (F6, branches and worktrees), changeset review (F7, diff and merge), and history and revert (F13). The product no longer wants three of those:

| Decision | Consequence |
| --- | --- |
| Agent changes are applied without review | F7 goes away. No diff, no merge, no accept or reject |
| No history yet | F13 goes away. No revert, no old versions of a page |
| Edits are locked while a run is active | F6 needs no branches and no three-way merge: nothing else can change the wiki while a run works on it |
| An activity log table records what changed | Commit messages and trailers stop being the log |

Without those, git is only an expensive way to write files. This PRD removes it completely: no `git` binary, no repos, no commit SHAs. In their place:

1. **A wiki is a plain directory** of markdown files at `<WIKI_DATA_DIR>/<id>/`.
2. **A new wiki library**, `server/lib/wiki/`, owns everything about a wiki: lifecycle, files, the rules for who may change what, locking and the activity log. Routes, ingest and the CLI scripts go through it, and nothing else touches the data directory.
3. **One write path, `change()`**: every modification (a source, a run, an edit) is one *change*. A change is validated, written to a journal, applied all-or-nothing, and recorded as one row in `app.wiki_activity`.
4. **A lease in Postgres**, `app.wiki_lock`, so one writer works on a wiki at a time, including the F6 worker, which runs in its own process.

This is not a port of `wiki-repo.ts`. That module's interface (`commitFiles`, `readAt`, `head`, branches, `BranchMovedError`) describes git and goes away with it. No compatibility layer is kept.

### What git did, and what replaces it

| Git gave us | Replaced by |
| --- | --- |
| Atomic multi-file write (one commit, `update-ref`) | The change journal: write the intent, apply it, replay it at boot if the process died mid-apply |
| Compare-and-swap on the branch (`BranchMovedError`) | The wiki lease: a change can only be made by the lease holder |
| Commit message and trailers as the log | `app.wiki_activity` rows |
| `commit_sha` on `app.source` | `app.source.change_id`, the activity row that added it |
| Run branch and worktree (F6) | A run stage: an overlay of the run's writes, applied as one change when the run ends |
| `git archive` snapshot for the sandbox | A read-only mount of the wiki directory, which can't change while the run holds the lease |
| Export from a checkout (F12) | A zip of the directory |
| `.git.tmp` then rename on create | The same, with a plain directory |

## Goals and non-goals

**Goals**

1. No code path runs `git`, and the server boots on a machine without it.
2. Every wiki modification goes through one function and leaves exactly one activity row.
3. A crash at any point leaves each wiki either before or after a change, never half-applied, once the boot sweep has run.
4. Two writers can never interleave on one wiki, whether they run in the same process or different ones.
5. The wiki directory is a plain folder an operator can read, back up or zip with standard tools.
6. Starting over is one documented step: existing wikis are not carried over (see *Existing data*).

**Non-goals**

- History, old versions, undo or revert (F13 is dropped for now). See *Risks*.
- Changeset review (F7 is dropped).
- Merging concurrent edits. The lease rules them out.
- Mirroring to R2 and backups. They stay with the durability work, and copying a directory is simpler than mirroring a repo.
- Converting existing git-backed wikis. There is only local development data, and it is dropped.
- Logging reads (page views, queries). The activity log records changes only.
- Building F6 itself. This PRD fixes the contract F6 uses (lease, stage, apply) so F6 doesn't have to reopen storage.

## User-visible changes

Most of this work is invisible. Two things change for the owner:

| Where | Change |
| --- | --- |
| Workspace, while an agent run is active (F6) | Adding a source and editing pages (F9) are disabled, with *The agent is updating this wiki*. Reading still works. Delete returns `409 run_active`, as F2 already specifies |
| Workspace, new **Activity** view (P1) | A list of what changed, newest first: *Added source "Attention Is All You Need"*, *Agent updated 4 pages*, *Renamed to "Rust async"*, each with time and the files touched |

## The wiki library (`server/lib/wiki/`)

One folder, one public entry point (`index.ts`). Callers import from it only, and the files behind it are private to the library. Every file stays importable from plain Node (no Nitro auto-imports), because the CLI scripts use it.

It lives in `server/lib/`, not `server/utils/`, because Nitro auto-imports every export of every file under `server/utils/`, nested folders included, which would make the library's internals global names. `server/utils/wiki.ts` re-exports the public API so routes still get it auto-imported.

| File | Owns |
| --- | --- |
| `index.ts` | The public API below, and its types |
| `errors.ts` | `WikiError` (status, code, field), moved from `wikis.ts`, plus `WikiBusyError` and `ChangeRuleError` |
| `layout.ts` | `WIKI_DATA_DIR`, id → directory, relative path → absolute path (the only place paths are built) |
| `files.ts` | Atomic file write, read, list, directory create, move to trash. Uses the sync fs API: the boot replay has to finish before requests (a Nitro plugin can't await), and one code path for both is worth a few milliseconds |
| `rules.ts` | Who may change which paths, and how (pure functions, no I/O) |
| `journal.ts` | Writing, replaying and removing pending changes |
| `changes.ts` | `change()`: lease check → rules → journal → apply → activity row |
| `activity.ts` | Inserting and listing `app.wiki_activity` rows |
| `lock.ts` | The Postgres lease: acquire, heartbeat, release, expire |
| `stage.ts` | Run stages for F6: overlay writes, reads through the overlay, turning the overlay into a change |
| `lifecycle.ts` | Create, rename, delete, restore, purge, list (today's `wikis.ts`) |
| `sweep.ts` | Boot: leftover temp directories, journal replay, orphans, expired leases |

**Removed:** `wiki-repo.ts`, `wikis.ts`, `wiki-locks.ts`, `wiki-summary.ts`, and git's parts of `ingest/source-commit.ts` (`BranchMovedError`, `maintain`, `sourceCommitMessage`). What's left of that file is the ingest session (lease, deadline, save), renamed `ingest/session.ts`. The progress step `commit` is now `save`.

**Stays where it is:** `sources.ts`, `source-manifest.ts` and `blob-store.ts`. Sources are their own domain. They use the wiki library to write and the blob store for binaries.

### Public API

```ts
// Lifecycle (owner-scoped, as today)
wikis.list(ownerId): Promise<WikiSummary[]>                // includes pageCount
wikis.create(ownerId, { name, template, templateName, files }): Promise<WikiSummary>  // logs wiki.created
wikis.rename(ownerId, id, name): Promise<WikiSummary>      // row only, logs wiki.renamed
wikis.remove(ownerId, id, confirmName): Promise<Wiki>      // takes the lease (409 if held), logs wiki.deleted
wikis.get(ownerId, id) · wikis.bySlug(ownerId, slug)       // 404 if missing or deleted
wikis.open(ownerId, id): Promise<WikiHandle>               // get + wikiAt
// CLI only
wikis.restore(idOrSlug) · wikis.expired(days) · wikis.purge(id)

wikiAt(id): WikiFiles                                      // for code that already checked ownership (ingest, sweeps)

interface WikiFiles {
  tree(): Promise<string[]>                                // every file path, sorted
  read(path: string): Promise<string | null>               // null for invalid paths, hidden files, symlinks
  activity(opts?: { before?: string; limit?: number }): Promise<ActivityEntry[]>
  holder(): Promise<LockHolderKind | null>

  lock(holder: LockHolder): Promise<Lease>                 // throws WikiBusyError (409 busy | run_active)
  change(lease: Lease, change: Change, opts?: ChangeOptions): Promise<ActivityEntry>
  stage(lease: Lease, runId: string): RunStage             // F6
}
interface WikiHandle extends WikiFiles { readonly wiki: Wiki }

interface ChangeOptions {
  inTx?: (tx: PoolClient, entry: ActivityEntry) => Promise<void>
  afterJournal?: () => void                                // test hooks: a throw acts like a crash
  afterApply?: () => Promise<void> | void
  now?: Date
  mergeInto?: 'editing-session'                            // F5: fold a source.edited into the open session row (see Activity log)
}

interface Change {
  kind: 'source.added' | 'source.edited' | 'source.deleted' | 'run.applied' | 'page.edited'
  actor: 'ingest' | 'agent' | 'owner'
  title: string                                           // "Add source: …", the run summary, …
  details?: Record<string, unknown>                       // what the commit trailers held: sourceId, url, instruction, runId…
  put?: { path: string; content: string }[]
  delete?: string[]
}

interface Lease {
  readonly wikiId: string
  readonly holder: LockHolder                             // { kind: 'ingest' | 'run' | 'edit', id: string }
  readonly signal: AbortSignal                            // aborts if the lease is lost (heartbeat failed, expired)
  release(): Promise<void>
}
```

Templates are read with Nitro's `useStorage`, which plain Node can't use, so `create` takes the seed files from the caller instead of a template id. `inTx` runs inside the same Postgres transaction that inserts the activity row and bumps `app.wiki.updated_at`. Ingest uses it to insert the `app.source` row, so the source row, the activity row and the timestamp land together or not at all.

`change()` without a lease doesn't exist. A caller that makes a single change (an ingest, a page save in F9) takes the lease, makes the change and releases it. A run keeps the lease for its whole duration.

### Rules (`rules.ts`)

The rules are what `commitFiles` and `checkRawRule` enforced, plus the actors runs and editing need. Every change is checked against the wiki's current files before anything is written.

| Path | `ingest` | `agent` (F6) | `owner` (F5, F9) |
| --- | --- | --- | --- |
| `raw/<slug>.md` | Add only. Never replace or delete | No | Text sources only (F5): add, replace, delete, when the manifest entry for that path has `kind: "text"` |
| `raw/sources.json` | Replace only with an append-only change (`assertAppendOnly`) | No | Text sources only (F5): append a `kind: "text"` entry, change the `title` of one, or remove one whose file is deleted in the same change |
| `wiki/**/*.md` | No | Add, replace, delete | Add, replace, delete |
| `index.md` | No | Replace | Replace |
| `SCHEMA.md` | No | No | Replace |
| Anything else | No | No | No |

On every path:

- Relative, `/`-separated, no empty, `.` or `..` segments, and no segment starting with `.` (so nothing hidden, and nothing like `.git`).
- Lowercase kebab-case file names under `raw/` and `wiki/` (`^[a-z0-9]+(-[a-z0-9]+)*\.md$`). Other files are the fixed names above.
- UTF-8 text with no NUL bytes, and a 2 MB cap per file (F4 allows 2 MB of markdown for a long PDF). Binaries go to the blob store, as today.
- At most 200 files per change, and no path both put and deleted.

A broken rule throws `ChangeRuleError` (`422 rule`) naming the path, and nothing is written.

**Text sources (F5).** Pasted text has no original to stay faithful to, so the owner edits it in place: F5 saves the file 400 ms after typing stops. URL and PDF sources keep the add-only rule. `checkTextSourceEdit` in `rules.ts` enforces the owner column above:

- The `kind` comes from the *current* manifest on disk, never from the change, so a change can't make a URL or PDF source editable by calling it text. A new entry being appended must itself be `kind: "text"`.
- In `raw/sources.json`, every entry other than the one being edited must stay byte-identical, and so must every field of that entry except `title`. Removing an entry is allowed only for a `kind: "text"` entry whose `raw/<slug>.md` is deleted in the same change.
- A replace or delete of `raw/<slug>.md` with no matching `kind: "text"` entry fails, whatever else the change holds.

The check reads the same manifest `change()` already reads for `assertAppendOnly`, so it adds no I/O.

### Applying a change: the journal

A change touches several files (a source is the markdown plus the manifest, a run is many pages), and the filesystem has no multi-file transaction. A redo journal gives one:

1. **Validate** against the rules and the current files.
2. **Journal:** write `.journal/<wikiId>/<changeId>.json` with the full change (every put's content and every delete), fsync the file and its directory. From here on, the change *will* happen.
3. **Apply:** for each put, write `<file>.<rand>.tmp` in the target directory, fsync it, then `rename` it over the target. Then do the deletes. `raw/sources.json` and `index.md` go last, so a reader that sees the new manifest always finds the files it names.
4. **Record:** one Postgres transaction inserts the activity row (id = change id), or with `mergeInto` updates the open session row (see *Activity log*), sets `app.wiki.updated_at`, and runs `inTx`.
5. **Clear:** delete the journal file.

**Recovery.** At boot, before any request is served, `sweep.ts` replays every journal file it finds: it repeats step 3 (puts overwrite and deletes ignore missing files, so a replay is safe to run twice), inserts the activity row with `on conflict do nothing`, and deletes the journal file. The rules are not checked again, since they passed before the journal was written. `inTx` work is not replayed: the source sweep already re-creates missing `app.source` rows from the manifest (F3.16), and it now also fills in `change_id` from the activity row's `details.sourceId`.

Readers don't take the lease. During the few milliseconds of step 3 a reader may see some of a change's files and not others. With the manifest written last, that is never a broken state.

### The lease (`lock.ts`)

Today's lock is a `Set` in the Nitro process. The F6 worker is a separate process, so the lock moves to Postgres:

```sql
create table app.wiki_lock (
  wiki_id      text primary key references app.wiki (id) on delete cascade,
  holder_kind  text not null check (holder_kind in ('ingest', 'run', 'edit')),
  holder_id    text not null,
  acquired_at  timestamptz not null default now(),
  expires_at   timestamptz not null
);
```

- **Acquire:** `insert … on conflict (wiki_id) do update … where app.wiki_lock.expires_at < now() returning *`. No row back means someone else holds it: `WikiBusyError`, which is `409 run_active` when the holder is a run and `409 busy` otherwise. The body includes `holder: 'ingest' | 'run' | 'edit'`, so the client can say which.
- **Heartbeat:** every 20 s the holder extends `expires_at` to now + 60 s. A failed heartbeat aborts `lease.signal`, and `change()` refuses to start once the signal has aborted.
- **Release:** `delete … where wiki_id = $1 and holder_id = $2`. A crashed holder's lease expires on its own after 60 s.
- **Change checks:** `change()` checks that the lease row is still this holder's before it writes the journal. The apply that follows takes milliseconds, and another writer can only take the lease after 60 s without a heartbeat, so the two can't overlap in practice. The record transaction locks the lease row (`select … for update`) while it inserts the activity row.

**What the lease blocks.** One holder per wiki, for every kind of write. That includes adding a source during a run: sources only touch `raw/`, which runs can't write, but a run that started from the old manifest wouldn't know about the new source.

| While the holder is… | Add a source | Edit a page (F9) | Rename | Delete | Read |
| --- | --- | --- | --- | --- | --- |
| an ingest | `409 busy` | `409 busy` | Allowed (row only) | `409 busy` | Allowed |
| a run (F6) | `409 run_active` | `409 run_active` | Allowed | `409 run_active` | Allowed |
| an edit save | `409 busy` (milliseconds) | `409 busy` | Allowed | `409 busy` | Allowed |

F5's text-source saves take an `edit` lease (`{ kind: 'edit', id: sourceId }`) for each save and release it at once, so the lease is held for milliseconds, every 400 ms to 2 s while the owner types. Saves that get `409 busy` retry with backoff on the client; `409 run_active` makes the editor read-only until the run ends.

### Activity log (`app.wiki_activity`)

```sql
create table app.wiki_activity (
  id        text primary key check (id ~ '^[a-z0-9]{12}$'),   -- the change id
  wiki_id   text not null references app.wiki (id) on delete cascade,
  at        timestamptz not null default now(),
  kind      text not null check (kind in (
              'wiki.created', 'wiki.renamed', 'wiki.deleted', 'wiki.restored',
              'source.added', 'source.edited', 'source.deleted',            -- edited, deleted: F5 text sources
              'run.applied', 'run.discarded', 'page.edited')),
  actor     text not null check (actor in ('owner', 'ingest', 'agent', 'system')),
  title     text not null check (char_length(title) between 1 and 200),
  details   jsonb not null default '{}',
  files     jsonb not null default '[]'                         -- [{ "path": "wiki/x.md", "op": "add" | "update" | "delete" }]
);
create index wiki_activity_wiki_at on app.wiki_activity (wiki_id, at desc, id desc);
-- RLS on, no policies, and the same revoke block as the other app tables.
```

- Every `change()` writes one row with `files` filled in, except a `source.edited` change with `mergeInto` (below). Lifecycle operations write rows with no files (`wiki.renamed` keeps `{ from, to }` in `details`).
- `details` takes over the commit trailers. For `source.added`: `{ sourceId, kind, url?, instruction?, snapshotOf? }`. For `source.edited`: `{ sourceId, words, saves, since }`. For `source.deleted`: `{ sourceId, title }`. For `run.applied`: `{ runId, operation, toolCalls, tokens }`.
- **Editing sessions (F5).** A text source is saved every 400 ms to 2 s while the owner types, so one row per save would log about 1,800 rows an hour. With `mergeInto: 'editing-session'`, a `source.edited` change updates the wiki's latest activity row instead of inserting one, when that row is a `source.edited` for the same source, is less than 10 minutes old, and nothing else has been logged on the wiki since. The update moves `at` forward, sets `title` to the latest one, adds `raw/sources.json` to `files` if this save changed the title, and counts `details.saves` up. Otherwise a new row is inserted. The journal and the file write still happen on every save, so crash safety is unchanged. A replayed journal of a merged save inserts its own row (`on conflict do nothing`), which at worst splits one session into two rows.
- **Empty pages (F5).** When an empty text source that was never edited is deleted automatically (the owner clicked **New page** and left), the change deletes its `source.added` row instead of logging a `source.deleted`, so a stray click leaves no trace.
- `run.discarded` records a run that failed or was cancelled, with no files, so the log explains why nothing changed.
- Rows are deleted with the wiki on purge (cascade). The log is not rebuildable from disk, so Postgres backups cover it.
- `GET /api/wikis/:id/activity?before=<id>&limit=50` returns entries newest first (P0). The Activity view uses it (P1).

`app.source` changes with it: `commit_sha` is dropped and `change_id text references app.wiki_activity (id)` is added, nullable so the boot sweep can re-create a row before it knows the change.

### Run stages, for F6 (`stage.ts`)

F6 builds on this contract and doesn't touch storage:

1. The worker takes the lease as `{ kind: 'run', id: runId }` and keeps it, heartbeating, until the run ends.
2. `wiki.stage(lease, runId)` makes `.runs/<runId>/` with a `put/` tree and a `deleted.json` list. The agent's `write_page`, `edit_page` and `update_index` write there, checked against the `agent` rules on every call, so a bad write fails at the tool call and not at the end.
3. `read_page`, `list_pages` and `search` read through the stage: the run's writes first, then the live directory.
4. The Bash sandbox gets the live wiki directory mounted read-only. Nothing else can write to it while the run holds the lease, so it is a stable snapshot, and no copy is needed. As before, the agent's own writes show up in the tools, not in Bash.
5. When the run ends, `stage.toChange(summary)` turns the overlay into one `run.applied` change, and `change()` applies it. There is no review step: the run's pages are live as soon as it finishes.
6. A failed or cancelled run deletes its stage and logs `run.discarded`. Nothing in the wiki changed.
7. The boot sweep deletes stages whose run no longer holds a lease.

## Directory layout

```
<WIKI_DATA_DIR>/
  <id>/                    a wiki: SCHEMA.md, index.md, wiki/, raw/
  .tmp/<id>/               a wiki being created (renamed into place when complete)
  .journal/<id>/<change>.json   changes written but not yet fully applied
  .runs/<runId>/           run stages (F6)
  .trash/<id>-<unix-ts>/   deleted wikis, kept 30 days
```

- Everything the library keeps for itself starts with `.`, so it can't collide with a wiki id (`^[a-z0-9]{12}$`), and the wiki directory itself holds only the wiki's files. That's the directory the sandbox mounts and export zips.
- `.journal/` and `.runs/` sit outside the wiki directory on purpose, so neither the sandbox nor a zip ever sees them.
- `raw/.gitkeep` goes away. New wikis are seeded with `raw/sources.json` holding an empty manifest (`[]`), so `raw/` exists from the start, as F5's always-visible **Sources** folder needs.

## Functional requirements

| ID | Requirement | Priority |
| --- | --- | --- |
| S.1 | `server/utils/wiki/` with the API, rules, journal and layout above; `wiki-repo.ts`, `wikis.ts`, `wiki-locks.ts`, `wiki-summary.ts` deleted | P0 |
| S.2 | Migration: `delete from app.wiki` (cascades to `app.source`), then `app.wiki_activity`, `app.wiki_lock`, `app.source.change_id`, drop `app.source.commit_sha` | P0 |
| S.3 | Create writes `.tmp/<id>/`, fsyncs, renames into place, inserts the row and logs `wiki.created`; a failed insert removes the directory | P0 |
| S.4 | Rename, delete and restore log `wiki.renamed`, `wiki.deleted` and `wiki.restored`; delete and restore move directories in and out of `.trash/` | P0 |
| S.5 | Ingest (F3, F4, and F5 when built) takes the lease, writes the source with one `change()`, and inserts `app.source` in `inTx`; `source.added` carries what the trailers did | P0 |
| S.6 | Lease in Postgres with heartbeat and expiry; `409 busy` / `409 run_active` with `holder` in the body | P0 |
| S.7 | Boot sweep: no `git` check; data dir writable; remove `.tmp/`; replay `.journal/`; delete stale `.runs/`; delete expired leases; report wiki directories with no row and rows with no directory; source sweep fills `change_id` | P0 |
| S.8 | `GET /api/wikis/:id/activity` | P0 |
| S.9 | Boot refuses to start while any `*.git` directory is left in `WIKI_DATA_DIR` or its trash, pointing to *Existing data* | P0 |
| S.10 | Tree and file routes, page counts, the blob route's manifest check and the CLI scripts use the library | P0 |
| S.11 | `stage()` and the `agent` rules, ready for F6 (built and tested; nothing calls it until F6) | P1 (with F6) |
| S.12 | Activity view in the workspace | P1 |
| S.13 | Client: disable ingest and editing on `409 run_active` with the banner (wired up for real by F6) | P1 |
| S.14 | Text-source rules for the `owner` actor: `checkTextSourceEdit` (replace and delete `raw/<slug>.md` and edit its manifest `title`, only for `kind: "text"`) | P0 (with F5) |
| S.15 | Activity kinds `source.edited` and `source.deleted` (migration on the `kind` check); `mergeInto: 'editing-session'`; removing the `source.added` row when an empty page is deleted automatically | P0 (with F5) |

## Existing data

Existing wikis are dropped, not converted. Only local development data exists, and nothing in it is worth a conversion script. Each developer resets once, after pulling this change:

1. Stop the dev server.
2. Delete the wiki and blob directories (`./data/wikis` and `./data/blobs` by default, or `WIKI_DATA_DIR` and `BLOB_DATA_DIR`). Blobs are keyed by wiki id, so they go too.
3. Apply the migrations (`npx supabase migration up`). S.2's migration starts with `delete from app.wiki`, which cascades to `app.source`. The owner account stays.

The migration is not reversible, and running it against a database with wikis worth keeping loses them. That's acceptable because no such database exists. If one appears before this ships, this section has to be revisited.

S.9 catches a skipped step 2: a leftover `<id>.git` stops the server at boot with a message pointing here, instead of showing an empty wiki list next to repos on disk.

## Security considerations

| Threat | Mitigation |
| --- | --- |
| Path traversal through a file path | `layout.ts` is the only place paths are built; segments are validated (no `..`, no leading `.`, no empty), and the resolved path must stay inside the wiki directory |
| Symlinks planted in a wiki directory | The library never creates them; reads and writes `lstat` first and refuse anything that isn't a regular file or directory |
| Agent writing outside its scope (F6) | `agent` rules checked on every staged write and again on the final change; `raw/` and `SCHEMA.md` are off limits |
| Agent changing files through Bash | Sandbox mount is read-only, as in the parent PRD |
| Two writers interleaving | Postgres lease; `change()` checks it in its record transaction |
| Half-applied change after a crash | Journal replay at boot, before requests are served |
| Command injection into git | Gone, along with git |

## Acceptance criteria

1. With `git` removed from `PATH`, the server boots, a wiki can be created, and a URL and a PDF can be added to it.
2. A new wiki is a directory `<WIKI_DATA_DIR>/<id>/` with the template's files and `raw/sources.json` holding `[]`, and its activity has one `wiki.created` row.
3. Adding a URL source writes `raw/<slug>.md` and one manifest line, inserts the `app.source` row with `change_id` set, and adds one `source.added` activity row whose `files` lists exactly those two paths.
4. Killing the process after the journal is written and before the apply finishes, then restarting, leaves the source fully applied, one activity row, and no journal file.
5. Killing the process before the journal is written leaves no trace in the wiki directory and no activity row.
6. With an `ingest` lease held, a second ingest gets `409 busy`. With a `run` lease held, an ingest gets `409 run_active` with `holder: 'run'`, and delete gets `409 run_active`. Rename still works.
7. A lease whose holder stops heartbeating can be taken by another writer after 60 s.
8. `change()` with an `ingest` actor that replaces an existing `raw/` file, edits a manifest line, or puts `wiki/x.md` fails with `422 rule` and writes nothing.
9. Paths with `..`, a leading `.`, a backslash, a NUL byte, or a symlink anywhere along them are refused.
10. With a leftover `<id>.git` directory in `WIKI_DATA_DIR`, the server refuses to boot and names *Existing data*.
11. `GET /api/wikis/:id/activity` returns entries newest first and pages with `before`.
12. Nothing under `server/`, `app/`, `scripts/` or `shared/` mentions git, commits or SHAs.
13. (F5) An `owner` change can replace and delete `raw/<slug>.md` and change its manifest `title` when the entry is `kind: "text"`. The same change on a `kind: "url"` or `kind: "pdf"` entry, a change to any other field or any other entry of the manifest, or a manifest entry removed without deleting its file fails with `422 rule` and writes nothing.
14. (F5) 300 `source.edited` changes with `mergeInto` for one source within 10 minutes leave one activity row with `details.saves = 300`. A change to another source, or a gap over 10 minutes, starts a new row.

## Test plan

- **Unit:** `rules.ts` as a table (actor × path × op × exists); `layout.ts` path validation, including symlinks, Unicode look-alikes and `.` segments; journal replay idempotence (apply twice, same result).
- **Integration (local Supabase, temp data dirs):** criteria 1–11. The F3 and F4 tests change from `git rev-parse`/`git diff` assertions to directory and activity assertions; their `afterCommit` hooks become `afterApply`, plus a new hook between journal and apply for criterion 4.
- **Lease:** two processes (the test runner plus a child process) racing to acquire; heartbeat loss aborting `lease.signal`.
- **Manual:** follow *Existing data* on a machine with old wikis, then create a wiki from each template and add a URL and a PDF source.

## Status (Nov 27, 2026)

P0 (S.1–S.10) and S.11 are built. S.12 (Activity view) and S.13 (client banner on `409 run_active`) are not: there's no run yet to trigger S.13, and the activity endpoint is ready for S.12. S.14 and S.15 were built with F5 (`checkTextSourceEdit` in `rules.ts`; `mergeInto` and `forgetSource` in `changes.ts`; migration `20261128120000_source_text.sql`), tested in `test/unit/text-source.test.ts` and `test/integration/ingest-text.test.ts`. Tests: `test/unit/wiki-rules.test.ts`, `test/integration/wiki-storage.test.ts`, and the F3 and F4 integration tests moved off git.

## Rollout

1. Migration S.2 (which drops existing wikis).
2. The library: `layout`, `files`, `rules`, `journal`, `lock`, `activity`, `changes`, then `lifecycle` and `sweep`.
3. Move the callers: routes, `sources.ts`, `ingest/source-commit.ts`, the boot plugin, `wiki:restore` and `wiki:purge`. Delete the git modules.
4. Update the tests.
5. Reset local data as in *Existing data*.
6. Docs: mark F2's storage decision as replaced; update F3, F4 and F5 ("commit" becomes "change", trailers become activity details, the "Shrinking the wiki git object store" doc is retired); in the parent PRD, drop F7 and F13, rewrite *Run lifecycle* and *Wiki storage*; update `CLAUDE.md` (stack, boot checks, scripts, and the reset steps).

Estimate: 3 days. About a day for the library core (journal, rules, lease), a day to move the callers and tests, and half a day for docs.

## Risks

| Risk | Mitigation |
| --- | --- |
| **A bad run can't be undone.** No review and no history means a run that rewrites pages badly is permanent | Accepted for now. The cheapest fix when it matters is a P2 "undo last run": keep the previous content of each file a run changes for 7 days, next to its activity row |
| Activity log and files drift apart (a row with no change, or the reverse) | Both are written by `change()` only, and the journal replay re-inserts the row; the log is a record, not a source of truth for content |
| Data loss with no history to fall back on | Back up `WIKI_DATA_DIR` and Postgres together (durability work); the directory is easy to copy |
| F5 was specified on top of commits | Done: the F5 PRD now uses changes and activity rows |
| Editable text sources (F5) weaken "sources are immutable" | Limited to `kind: "text"` by a rule that reads the manifest on disk; URL and PDF sources stay add-only. F6 records the hash it ingested so a later edit shows up as *Changed since the agent read it* |

## Decisions

- [x] Can a source be added while a run is active? **No.** One lease covers every write (see *The lease*). Revisit if runs get long.
- [x] Convert existing wikis or drop them? **Drop them.** There is no conversion script (see *Existing data*).
- [x] Log reads (page views, queries)? **No.** The activity log records changes only.
- [x] Can the owner edit a source in place? **Only pasted text (F5).** Saves go straight to `raw/<slug>.md`, 400 ms after typing stops, with no draft step; URL and PDF sources stay add-only.
