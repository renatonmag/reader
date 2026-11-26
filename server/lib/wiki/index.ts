// The wiki library: the only code that touches WIKI_DATA_DIR. Everything
// else (routes, ingest, CLI scripts) goes through this file.
//
//   wikis.*            lifecycle, owner-scoped: list, create, rename, remove, open…
//   wikiAt(id)         a wiki's files, for code that already checked ownership
//   handle.lock()      the wiki's lease (one writer at a time)
//   handle.change()    the one write path: rules → journal → apply → activity row
//   handle.stage()     an agent run's staged writes (F6)
//
// Plain Node imports only (no Nitro auto-imports): the CLI scripts use this too.
// See docs/PRD Wiki Storage Without Git.md.
import { listActivity } from './activity'
import { applyChange, type Change, type ChangeOptions } from './changes'
import { listFiles, readText } from './files'
import { resolveIn, wikiDir } from './layout'
import { lifecycle, type Wiki } from './lifecycle'
import { acquireLease, leaseHolder, type Lease, type LockHolder } from './lock'
import { RunStage } from './stage'

export { ChangeRuleError, WikiBusyError, WikiError } from './errors'
export { MAX_WIKIS, TRASH_DAYS, type Wiki, type WikiFile } from './lifecycle'
export { LEASE, type Lease, type LockHolder } from './lock'
export { MAX_FILE_BYTES, type ChangeActor } from './rules'
export { prepareSync, sweep as sweepWikiData, wikiDirIds, type PrepareReport } from './sweep'
export type { Change, ChangeOptions } from './changes'
export type { RunStage } from './stage'

export interface WikiFiles {
  readonly id: string
  /** Every file path, sorted. */
  tree(): Promise<string[]>
  /** A file's text, or null if the path is invalid or there's no such file. */
  read(path: string): Promise<string | null>
  activity(opts?: { before?: string; limit?: number }): ReturnType<typeof listActivity>
  /** Who holds the lease right now, or null. */
  holder(): ReturnType<typeof leaseHolder>
  /** Takes the lease, or throws `WikiBusyError`. Release it when done. */
  lock(holder: LockHolder): Promise<Lease>
  /** Applies one change. The lease must be this wiki's and still held. */
  change(lease: Lease, change: Change, opts?: ChangeOptions): ReturnType<typeof applyChange>
  /** An agent run's stage. The lease must be a run lease for this wiki. */
  stage(lease: Lease, runId: string): RunStage
}

export interface WikiHandle extends WikiFiles {
  readonly wiki: Wiki
}

const checkLease = (id: string, lease: Lease) => {
  if (lease.wikiId !== id) throw new Error(`Lease for wiki ${lease.wikiId} used on ${id}.`)
  return lease
}

/** The files of wiki `id`. No ownership check: callers have done it already. */
export function wikiAt(id: string): WikiFiles {
  const root = wikiDir(id)
  return {
    id,
    tree: async () => listFiles(root),
    async read(p) {
      const abs = resolveIn(root, p)
      if (!abs) return null
      try {
        return readText(root, abs)
      } catch {
        return null
      }
    },
    activity: (opts) => listActivity(id, opts),
    holder: () => leaseHolder(id),
    lock: (holder) => acquireLease(id, holder),
    change: (lease, change, opts) => applyChange(checkLease(id, lease), change, opts),
    stage: (lease, runId) => new RunStage(checkLease(id, lease), runId),
  }
}

export const wikis = {
  ...lifecycle,

  /** The owner's live wiki, by id. Throws `404 not_found`. */
  async open(ownerId: string, id: string): Promise<WikiHandle> {
    const wiki = await lifecycle.get(ownerId, id)
    return { ...wikiAt(wiki.id), wiki }
  },
}
