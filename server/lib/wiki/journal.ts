// The redo journal that makes a multi-file change all-or-nothing. A change is
// written in full to `.journal/<wikiId>/<id>.json` before any wiki file is
// touched; once that file exists, the change will happen, now or on replay at
// boot. Applying is idempotent (puts overwrite, deletes skip missing files),
// so replaying a change that was half or fully applied is safe.
import path from 'node:path'
import type { ActivityEntry } from '../../../shared/types'
import { listDirs, readText, removeFile, removeTree, writeAtomic, listFiles } from './files'
import { MANIFEST_PATH } from '../../utils/source-manifest'
import { journalDir, journalRoot, resolveIn, wikiDir, ID } from './layout'

export interface JournalEntry {
  /** The activity row this change records (its `files` already filled in). */
  activity: ActivityEntry
  put: { path: string; content: string }[]
  delete: string[]
}

/** Written last, so a reader that sees the new manifest or index finds what it names. */
const LAST = new Set([MANIFEST_PATH, 'index.md'])

export function writeJournal(entry: JournalEntry) {
  const dir = journalDir(entry.activity.wikiId)
  writeAtomic(journalRoot(), path.join(dir, `${entry.activity.id}.json`), JSON.stringify(entry))
}

export function removeJournal(wikiId: string, id: string) {
  removeFile(journalRoot(), path.join(journalDir(wikiId), `${id}.json`))
}

/** Applies a journaled change to the wiki's files. */
export function applyJournal(entry: JournalEntry) {
  const root = wikiDir(entry.activity.wikiId)
  const abs = (p: string) => {
    const a = resolveIn(root, p)
    if (!a) throw new Error(`Invalid path in journal: ${p}`)
    return a
  }
  const puts = [...entry.put].sort((a, b) => Number(LAST.has(a.path)) - Number(LAST.has(b.path)))
  for (const f of puts.filter((f) => !LAST.has(f.path))) writeAtomic(root, abs(f.path), f.content)
  for (const p of entry.delete) removeFile(root, abs(p))
  for (const f of puts.filter((f) => LAST.has(f.path))) writeAtomic(root, abs(f.path), f.content)
}

/** Every pending change on disk, oldest first per wiki. Unreadable files are reported, not thrown. */
export function pendingJournals(): { entries: JournalEntry[]; unreadable: string[] } {
  const entries: JournalEntry[] = []
  const unreadable: string[] = []
  for (const wikiId of listDirs(journalRoot())) {
    if (!ID.test(wikiId)) continue
    const dir = journalDir(wikiId)
    for (const name of listFiles(dir)) {
      if (!/^[a-z0-9]{12}\.json$/.test(name)) continue
      try {
        const entry = JSON.parse(readText(journalRoot(), path.join(dir, name))!) as JournalEntry
        if (entry.activity?.wikiId !== wikiId) throw new Error('wrong wiki')
        entries.push(entry)
      } catch {
        unreadable.push(path.join(dir, name))
      }
    }
  }
  entries.sort((a, b) => a.activity.at.localeCompare(b.activity.at))
  return { entries, unreadable }
}

/** Drops a wiki's journal directory (purge). */
export function removeJournals(wikiId: string) {
  removeTree(journalDir(wikiId))
}
