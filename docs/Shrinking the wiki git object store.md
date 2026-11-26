# Shrinking the wiki git object store

> **Retired (Nov 27, 2026).** Wikis are no longer git repos ([Wiki Storage Without Git](./PRD%20Wiki%20Storage%20Without%20Git.md)), so nothing here applies. Kept for the record.

Nov 26, 2026 · @Renato Magalhães

Markdown history packs to a few MB in git; a large object store almost always means binaries, unpacked objects or churning files, and all three are fixable without dropping git.

## Diagnose

Run these in a wiki repo first; the biggest blobs usually point straight at the cause.

```bash
git count-objects -vH          # loose vs packed size
git rev-list --objects --all \
  | git cat-file --batch-check='%(objectsize) %(rest)' \
  | sort -n | tail -20         # the 20 largest blobs
```

## Causes and fixes

Fix 1 and 2 first: together they usually take a repo down to a few MB.

| # | Cause | Why it grows | Fix |
| --- | --- | --- | --- |
| 1 | Binaries in the repo (PDFs, images, raw sources) | Git can't delta-compress them, and keeps every version forever | Store `raw/` and images in R2 or S3 by content hash; commit only a manifest such as `raw/sources.json` with `{id, hash, url, title}` |
| 2 | Loose objects never packed | Each write stores a full zlib copy of the file | `git maintenance start` per repo, or `git gc` after each accepted changeset; packed markdown is often 10–50× smaller |
| 3 | `log.md` change on every commit | Large, constantly changing files add a big blob each time | Drop `log.md` (commit messages are the log); |
| 4 | Many commits and rejected runs | Committing on every tool call multiplies blobs, and dead run branches keep them reachable | One commit per run by default: tool calls only change files in the run's worktree, and the run commits once when it ends, so nothing needs squashing; delete run branches; expire reflogs early so `gc` can prune rejected work |
| 5 | A full clone per run | Each clone duplicates the object store | One bare repo per wiki plus `git worktree add` per run; for the sandbox, pipe `git archive HEAD` into `tar -x` to get a plain snapshot with no `.git` |

## Settings to apply

Run once per wiki repo; after that, packing and pruning happen on their own.

```bash
# keep history packed in the background
git maintenance start

# let gc drop rejected runs quickly
git config gc.reflogExpire 7.days
git config gc.reflogExpireUnreachable now

# one-time cleanup of what is already there
git gc --aggressive --prune=now
```

If binaries are already in history, step 1 stops new ones but old ones stay until you rewrite history with `git filter-repo --path raw/ --invert-paths`; run that only on a backup copy first.
