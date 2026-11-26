// One writer per wiki at a time, across processes (the F6 worker runs apart
// from Nitro): a lease row in `app.wiki_lock`. The holder renews it every
// `LEASE.heartbeatMs`; a row whose `expires_at` has passed can be taken over,
// so a crashed holder blocks the wiki for at most `LEASE.ttlMs`.
import type pg from 'pg'
import type { LockHolderKind } from '../../../shared/types'
import { getPool } from '../../utils/db'
import { WikiBusyError } from './errors'
import { newId } from './layout'

/** Tunable for tests. */
export const LEASE = { ttlMs: 60_000, heartbeatMs: 20_000 }

export interface LockHolder {
  kind: LockHolderKind
  /** The source, run or edit id. A fresh id is used when omitted. */
  id?: string
}

export interface Lease {
  readonly wikiId: string
  readonly holder: Required<LockHolder>
  /** Aborts if the lease is lost (a heartbeat failed or found it taken). */
  readonly signal: AbortSignal
  release(): Promise<void>
}

const secs = () => LEASE.ttlMs / 1000

/** Takes the wiki's lease, or throws `WikiBusyError` naming who holds it. */
export async function acquireLease(wikiId: string, holder: LockHolder): Promise<Lease> {
  const h = { kind: holder.kind, id: holder.id ?? newId() }
  const db = getPool()
  const { rows } = await db.query(
    `insert into app.wiki_lock (wiki_id, holder_kind, holder_id, expires_at)
     values ($1, $2, $3, now() + make_interval(secs => $4))
     on conflict (wiki_id) do update
       set holder_kind = excluded.holder_kind, holder_id = excluded.holder_id,
           acquired_at = now(), expires_at = excluded.expires_at
       where app.wiki_lock.expires_at < now()
     returning holder_id`,
    [wikiId, h.kind, h.id, secs()],
  )
  if (!rows[0]) {
    const { rows: cur } = await db.query<{ holder_kind: LockHolderKind }>('select holder_kind from app.wiki_lock where wiki_id = $1', [wikiId])
    throw new WikiBusyError(cur[0]?.holder_kind ?? 'edit')
  }

  const lost = new AbortController()
  let released = false
  const timer = setInterval(() => {
    db.query(
      `update app.wiki_lock set expires_at = now() + make_interval(secs => $3)
       where wiki_id = $1 and holder_id = $2 and expires_at > now() returning 1`,
      [wikiId, h.id, secs()],
    ).then(
      (r) => {
        if (!r.rowCount && !released) lost.abort(new WikiBusyError(h.kind, 'Lost the lock on this wiki. Try again.'))
      },
      (e) => {
        if (!released) lost.abort(e)
      },
    )
  }, LEASE.heartbeatMs)
  timer.unref()

  return {
    wikiId,
    holder: h,
    signal: lost.signal,
    async release() {
      if (released) return
      released = true
      clearInterval(timer)
      await db.query('delete from app.wiki_lock where wiki_id = $1 and holder_id = $2', [wikiId, h.id])
    },
  }
}

/**
 * Throws unless `lease` still holds its wiki. With a client inside a
 * transaction, also locks the lease row until the transaction ends.
 */
export async function assertHeld(lease: Lease, client?: pg.PoolClient) {
  if (lease.signal.aborted) throw lease.signal.reason
  const { rowCount } = await (client ?? getPool()).query(
    `select 1 from app.wiki_lock where wiki_id = $1 and holder_id = $2 and expires_at > now()${client ? ' for update' : ''}`,
    [lease.wikiId, lease.holder.id],
  )
  if (!rowCount) throw new WikiBusyError(lease.holder.kind, 'Lost the lock on this wiki. Try again.')
}

/** Who holds the wiki's lease right now, or null. */
export async function leaseHolder(wikiId: string): Promise<LockHolderKind | null> {
  const { rows } = await getPool().query<{ holder_kind: LockHolderKind }>(
    'select holder_kind from app.wiki_lock where wiki_id = $1 and expires_at > now()',
    [wikiId],
  )
  return rows[0]?.holder_kind ?? null
}

/** Run ids that hold a live lease (the boot sweep keeps their stages). */
export async function liveRunIds() {
  const { rows } = await getPool().query<{ holder_id: string }>(
    `select holder_id from app.wiki_lock where holder_kind = 'run' and expires_at > now()`,
  )
  return new Set(rows.map((r) => r.holder_id))
}

export async function deleteExpiredLeases() {
  const { rowCount } = await getPool().query('delete from app.wiki_lock where expires_at < now()')
  return rowCount ?? 0
}
