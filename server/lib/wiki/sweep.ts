// Boot: check the data dir, finish changes a crash interrupted, and clean up.
//
// `prepareSync` runs before the server takes requests: it creates the data
// dirs, refuses leftover git repos, removes half-made wikis and applies every
// journaled change to the files. `sweep` then records those changes, drops
// stale run stages and expired leases, and reports mismatches with Postgres.
import { accessSync, constants, mkdirSync } from 'node:fs'
import path from 'node:path'
import { recordReplayed } from './changes'
import { listDirs, removeTree } from './files'
import { applyJournal, pendingJournals, type JournalEntry } from './journal'
import { dataDir, ID, journalRoot, runsRoot, tmpRoot, trashRoot, runDir } from './layout'
import { deleteExpiredLeases, liveRunIds } from './lock'

export interface PrepareReport {
  /** Changes whose files were applied here and still need their activity row. */
  replayed: JournalEntry[]
  /** Journal files that couldn't be read (left in place, for a human). */
  unreadable: string[]
  failed: { id: string; error: unknown }[]
}

/** Every wiki directory id. */
export const wikiDirIds = () => listDirs(dataDir()).filter((n) => ID.test(n))

export function prepareSync(): PrepareReport {
  const dir = dataDir()
  for (const d of [dir, tmpRoot(), trashRoot(), journalRoot(), runsRoot()]) mkdirSync(d, { recursive: true })
  try {
    accessSync(dir, constants.W_OK)
  } catch {
    throw new Error(`[wiki] WIKI_DATA_DIR is not writable: ${dir}`)
  }
  const legacy = [...listDirs(dir), ...listDirs(trashRoot()).map((n) => `.trash/${n}`)].filter((n) => n.endsWith('.git'))
  if (legacy.length) {
    throw new Error(
      `[wiki] Found git repos from before wikis were plain directories (${legacy.join(', ')}). ` +
        `They can't be read any more: delete WIKI_DATA_DIR (${dir}) and BLOB_DATA_DIR, then run the migrations. ` +
        'See "Existing data" in docs/PRD Wiki Storage Without Git.md.',
    )
  }
  for (const n of listDirs(tmpRoot())) removeTree(path.join(tmpRoot(), n))

  const { entries, unreadable } = pendingJournals()
  const replayed: JournalEntry[] = []
  const failed: PrepareReport['failed'] = []
  for (const e of entries) {
    try {
      applyJournal(e)
      replayed.push(e)
    } catch (error) {
      failed.push({ id: e.activity.id, error })
    }
  }
  return { replayed, unreadable, failed }
}

/** The async half: records replayed changes, removes stale run stages and expired leases. */
export async function sweep(prepared: PrepareReport) {
  let recorded = 0
  for (const e of prepared.replayed) {
    try {
      await recordReplayed(e)
      recorded++
    } catch (err) {
      prepared.failed.push({ id: e.activity.id, error: err })
    }
  }
  const leasesExpired = await deleteExpiredLeases()
  const live = await liveRunIds()
  let stagesRemoved = 0
  for (const runId of listDirs(runsRoot())) {
    if (!ID.test(runId) || live.has(runId)) continue
    removeTree(runDir(runId))
    stagesRemoved++
  }
  return { recorded, leasesExpired, stagesRemoved }
}
