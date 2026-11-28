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
import { MANIFEST_PATH } from '../../utils/source-manifest'

export interface Change {
  kind: 'source.added' | 'source.edited' | 'source.deleted' | 'run.applied' | 'page.edited'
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
  /**
   * F5 (storage S.15): a `source.edited` change folds into the wiki's latest
   * activity row when that row is a `source.edited` for the same source
   * (`details.sourceId`), and a `page.edited` into one for the same
   * `details.path`, less than `EDIT_SESSION_MS` old, so an editing
   * session is one row, not one per save. Otherwise a row is inserted.
   */
  mergeInto?: 'editing-session'
  /**
   * F5: removes every activity row about this source id instead of logging
   * the change (an empty page deleted automatically leaves no trace).
   */
  forgetSource?: string
}

/** How long an editing session stays open between saves (F5). */
export const EDIT_SESSION_MS = 10 * 60 * 1000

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
  // The owner's text-source edits are checked against the manifest on disk (F5).
  const touchesRaw = ops.some((o) => o.path.startsWith('raw/'))
  const manifest = change.actor === 'owner' && touchesRaw ? before(MANIFEST_PATH) : undefined
  checkChange(change.actor, ops, { manifest })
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

  let recorded = activity
  const client = await getPool().connect()
  try {
    await client.query('begin')
    await assertHeld(lease, client)
    if (opts.forgetSource) await forgetSource(client, wikiId, opts.forgetSource)
    else {
      const merged = opts.mergeInto ? await mergeEdit(client, activity) : null
      if (merged) recorded = merged
      else await insertActivity(client, activity)
    }
    await touchWiki(client, wikiId, activity.at)
    await opts.inTx?.(client, recorded)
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
  return recorded
}

/**
 * Folds `e` (a `source.edited` or `page.edited`) into the wiki's latest activity row if that
 * row is the same source's open editing session. Returns the merged row, or
 * null when a new row is needed.
 */
async function mergeEdit(tx: pg.PoolClient, e: ActivityEntry): Promise<ActivityEntry | null> {
  if (e.kind !== 'source.edited' && e.kind !== 'page.edited') return null
  const { rows } = await tx.query<{ id: string; at: Date; kind: string; details: Record<string, unknown>; files: ActivityEntry['files'] }>(
    `select id, at, kind, details, files from app.wiki_activity where wiki_id = $1
     order by at desc, id desc limit 1 for update`,
    [e.wikiId],
  )
  const last = rows[0]
  // Same file: the same source (F5), or the same page path (owner page edits).
  const key = e.kind === 'source.edited' ? 'sourceId' : 'path'
  if (!last || last.kind !== e.kind || last.details[key] !== e.details[key]) return null
  if (new Date(e.at).getTime() - last.at.getTime() > EDIT_SESSION_MS) return null
  const files = [...last.files]
  for (const f of e.files) if (!files.some((g) => g.path === f.path)) files.push(f)
  const details = { ...last.details, ...e.details, saves: (Number(last.details.saves) || 1) + 1, since: last.details.since ?? last.at.toISOString() }
  await tx.query('update app.wiki_activity set at = greatest(at, $2), title = $3, details = $4, files = $5 where id = $1', [
    last.id,
    e.at,
    e.title,
    JSON.stringify(details),
    JSON.stringify(files),
  ])
  return { ...e, id: last.id, details, files }
}

/** Drops every activity row about a source (F5: an empty page that never got used). */
async function forgetSource(tx: pg.PoolClient, wikiId: string, sourceId: string) {
  await tx.query(`delete from app.wiki_activity where wiki_id = $1 and details->>'sourceId' = $2`, [wikiId, sourceId])
}

/** Records a change whose files are applied (replay, or a failed `inTx`), then drops its journal. */
export async function recordReplayed(entry: JournalEntry) {
  const db = getPool()
  if (await insertActivity(db, entry.activity, true)) await touchWiki(db, entry.activity.wikiId, entry.activity.at)
  removeJournal(entry.activity.wikiId, entry.activity.id)
}
