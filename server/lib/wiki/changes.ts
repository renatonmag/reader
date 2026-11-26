// The one write path into a wiki. A change is checked against the rules,
// journaled, applied, and recorded as one activity row, in that order:
//
//   1. lease still held?          → else WikiBusyError, nothing written
//   2. rules (rules.ts)           → else ChangeRuleError, nothing written
//   3. journal written            → from here the change will happen
//   4. files applied              (manifest and index last)
//   5. one transaction: lease row locked, activity row, wiki.updated_at, `inTx`
//   6. journal removed
//
// If the process dies after 3, the boot sweep finishes 4 and records 5
// (without `inTx`; the source sweep re-creates source rows from the manifest).
import type pg from 'pg'
import type { ActivityEntry } from '../../../shared/types'
import { getPool } from '../../utils/db'
import { activityTitle, insertActivity } from './activity'
import { readText } from './files'
import { applyJournal, removeJournal, writeJournal, type JournalEntry } from './journal'
import { newId, resolveIn, wikiDir } from './layout'
import { assertHeld, type Lease } from './lock'
import { checkChange, type ChangeActor, type PlannedOp } from './rules'
import { ChangeRuleError } from './errors'

export interface Change {
  kind: 'source.added' | 'run.applied' | 'page.edited'
  actor: ChangeActor
  /** "Add source: …", the run summary, … (cut to 200 characters). */
  title: string
  /** Structured facts about the change: sourceId, url, instruction, runId… */
  details?: Record<string, unknown>
  put?: { path: string; content: string }[]
  delete?: string[]
}

export interface ChangeOptions {
  /** Runs inside the transaction that records the change (e.g. the source row). */
  inTx?: (tx: pg.PoolClient, entry: ActivityEntry) => Promise<void>
  /** Test hook: after the journal is written, before any file changes. */
  afterJournal?: () => void
  /** Test hook: after the files change, before the change is recorded. A throw here acts like a crash. */
  afterApply?: () => Promise<void> | void
  now?: Date
}

/** Reads what each op would replace and checks the change against the rules. */
function plan(wikiId: string, change: Change): PlannedOp[] {
  const root = wikiDir(wikiId)
  const before = (p: string) => {
    const abs = resolveIn(root, p)
    if (!abs) throw new ChangeRuleError(`Invalid path: ${JSON.stringify(p)}`, p)
    return readText(root, abs)
  }
  const ops: PlannedOp[] = [
    ...(change.put ?? []).map((f) => ({ path: f.path, op: 'put' as const, content: f.content, before: before(f.path) })),
    ...(change.delete ?? []).map((p) => ({ path: p, op: 'delete' as const, before: before(p) })),
  ]
  checkChange(change.actor, ops)
  return ops
}

/** Bumps the wiki's `updated_at` along with the activity row. */
const touchWiki = (db: pg.Pool | pg.PoolClient, wikiId: string, at: string) =>
  db.query('update app.wiki set updated_at = greatest(updated_at, $2) where id = $1', [wikiId, at])

/** Applies `change` to the lease's wiki. Returns its activity entry. */
export async function applyChange(lease: Lease, change: Change, opts: ChangeOptions = {}): Promise<ActivityEntry> {
  const wikiId = lease.wikiId
  await assertHeld(lease)
  const ops = plan(wikiId, change)

  const activity: ActivityEntry = {
    id: newId(),
    wikiId,
    at: (opts.now ?? new Date()).toISOString(),
    kind: change.kind,
    actor: change.actor,
    title: activityTitle(change.title),
    details: change.details ?? {},
    files: ops.map((o) => ({ path: o.path, op: o.op === 'delete' ? 'delete' : o.before === null ? 'add' : 'update' })),
  }
  const entry: JournalEntry = {
    activity,
    put: (change.put ?? []).map((f) => ({ path: f.path, content: f.content })),
    delete: change.delete ?? [],
  }

  writeJournal(entry)
  opts.afterJournal?.()
  applyJournal(entry)
  await opts.afterApply?.()

  const client = await getPool().connect()
  try {
    await client.query('begin')
    await assertHeld(lease, client)
    await insertActivity(client, activity)
    await touchWiki(client, wikiId, activity.at)
    await opts.inTx?.(client, activity)
    await client.query('commit')
  } catch (e) {
    await client.query('rollback').catch(() => {})
    // The files are already changed. Record the change without `inTx` so the
    // log matches the files; the caller's own rows are rebuilt by its sweep.
    await recordReplayed(entry).catch(() => {})
    throw e
  } finally {
    client.release()
  }
  removeJournal(wikiId, activity.id)
  return activity
}

/** Records a change whose files are applied (replay, or a failed `inTx`), then drops its journal. */
export async function recordReplayed(entry: JournalEntry) {
  const db = getPool()
  if (await insertActivity(db, entry.activity, true)) await touchWiki(db, entry.activity.wikiId, entry.activity.at)
  removeJournal(entry.activity.wikiId, entry.activity.id)
}
