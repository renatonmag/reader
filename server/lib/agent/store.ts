// The run tables (PRD *Data model*): `app.agent_run` is the queue and the
// record, `app.agent_run_event` the run card's events. Plain Node.
import type pg from 'pg'
import type { AgentRun, AgentRunEvent, AgentRunStatus, RunFile, RunWarning } from '../../../shared/types'
import { getPool } from '../../utils/db'
import { newId } from '../wiki/layout'
import type { RunEventInput } from './events'

export interface RunRow {
  id: string
  wiki_id: string
  operation: 'ingest'
  source_id: string | null
  source_hash: string | null
  instruction: string | null
  retry_of: string | null
  status: AgentRunStatus
  reason: string | null
  summary: string | null
  warnings: RunWarning[]
  files: RunFile[]
  change_id: string | null
  model: string | null
  auth: 'subscription' | 'api_key' | null
  image: string | null
  runtime: 'sdk' | 'fake' | null
  turns: number
  cost_usd_estimate: string | null
  tool_calls: number
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  cancel_requested: boolean
  created_at: Date
  started_at: Date | null
  ended_at: Date | null
  source_title?: string | null
  source_path?: string | null
}

export const toRun = (r: RunRow, position?: number): AgentRun => ({
  id: r.id,
  wikiId: r.wiki_id,
  operation: r.operation,
  sourceId: r.source_id,
  sourceTitle: r.source_title ?? null,
  sourcePath: r.source_path ?? null,
  sourceHash: r.source_hash,
  instruction: r.instruction,
  retryOf: r.retry_of,
  status: r.status,
  reason: r.reason,
  summary: r.summary,
  warnings: r.warnings ?? [],
  files: r.files ?? [],
  changeId: r.change_id,
  model: r.model,
  auth: r.auth,
  runtime: r.runtime,
  turns: r.turns,
  toolCalls: r.tool_calls,
  tokens: { input: r.input_tokens, output: r.output_tokens, cacheRead: r.cache_read_tokens, cacheWrite: r.cache_write_tokens },
  costUsdEstimate: r.cost_usd_estimate === null ? null : Number(r.cost_usd_estimate),
  ...(position !== undefined ? { position } : {}),
  createdAt: r.created_at.toISOString(),
  startedAt: r.started_at?.toISOString() ?? null,
  endedAt: r.ended_at?.toISOString() ?? null,
})

const db = () => getPool()

const SELECT = `select r.*, s.title as source_title, s.path as source_path
  from app.agent_run r left join app.source s on s.id = r.source_id`

type Db = pg.Pool | pg.PoolClient

/** Appends an event and notifies listeners. Seq is the next number for the run. */
export async function appendEvent(runId: string, e: RunEventInput, client: Db = db()) {
  for (let attempt = 0; ; attempt++) {
    try {
      const { rows } = await client.query<{ seq: number; at: Date }>(
        `insert into app.agent_run_event (run_id, seq, type, data)
         values ($1, (select coalesce(max(seq), 0) + 1 from app.agent_run_event where run_id = $1), $2, $3)
         returning seq, at`,
        [runId, e.type, JSON.stringify(e.data)],
      )
      await client.query(`select pg_notify('agent_run_event', $1)`, [runId])
      return rows[0]!
    } catch (err) {
      // Two writers raced for the same seq (a cancel and the worker): try again.
      if ((err as { code?: string }).code === '23505' && attempt < 5) continue
      throw err
    }
  }
}

export async function listEvents(runId: string, after = 0, limit = 1000): Promise<AgentRunEvent[]> {
  const { rows } = await db().query<{ seq: number; at: Date; type: string; data: unknown }>(
    'select seq, at, type, data from app.agent_run_event where run_id = $1 and seq > $2 order by seq limit $3',
    [runId, after, limit],
  )
  return rows.map((r) => ({ seq: r.seq, at: r.at.toISOString(), type: r.type, data: r.data }) as AgentRunEvent)
}

export interface NewRun {
  wikiId: string
  sourceId: string
  sourceHash: string | null
  instruction: string | null
  retryOf?: string | null
}

/** Inserts a queued run (inside the caller's transaction when given) and wakes the worker. */
export async function insertRun(run: NewRun, client: Db = db()): Promise<RunRow> {
  const id = newId()
  const { rows } = await client.query<RunRow>(
    `insert into app.agent_run (id, wiki_id, operation, source_id, source_hash, instruction, retry_of)
     values ($1, $2, 'ingest', $3, $4, $5, $6) returning *`,
    [id, run.wikiId, run.sourceId, run.sourceHash, run.instruction, run.retryOf ?? null],
  )
  await appendEvent(id, { type: 'run.status', data: { status: 'queued' } }, client)
  await client.query(`select pg_notify('agent_run', $1)`, [id])
  return rows[0]!
}

export async function getRun(id: string, wikiId?: string): Promise<RunRow | null> {
  const { rows } = await db().query<RunRow>(`${SELECT} where r.id = $1 and ($2::text is null or r.wiki_id = $2)`, [id, wikiId ?? null])
  return rows[0] ?? null
}

/** How many runs are ahead of a queued one (the running one included). */
export async function queuePosition(r: RunRow): Promise<number> {
  if (r.status !== 'queued') return 0
  const { rows } = await db().query<{ n: string }>(
    `select count(*) as n from app.agent_run where status = 'running' or (status = 'queued' and (created_at, id) < ($1, $2))`,
    [r.created_at, r.id],
  )
  return Number(rows[0]!.n)
}

export async function apiRun(r: RunRow): Promise<AgentRun> {
  return toRun(r, r.status === 'queued' ? await queuePosition(r) : undefined)
}

/** Newest first; the active run (queued or running) first if any. */
export async function listRuns(wikiId: string, opts: { limit?: number; before?: string } = {}) {
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100)
  const { rows } = await db().query<RunRow>(
    `${SELECT} where r.wiki_id = $1
       and ($2::text is null or (r.created_at, r.id) < (select created_at, id from app.agent_run where id = $2))
     order by (r.status in ('queued', 'running')) desc, r.created_at desc, r.id desc limit $3`,
    [wikiId, opts.before ?? null, limit],
  )
  return Promise.all(rows.map(apiRun))
}

/** The source's queued or running run, if any. */
export async function activeRunFor(sourceId: string) {
  const { rows } = await db().query<RunRow>(`${SELECT} where r.source_id = $1 and r.status in ('queued', 'running') limit 1`, [sourceId])
  return rows[0] ?? null
}

/** Claims the oldest queued run: `running`, with `started_at`. Null if none, or if one is already running. */
export async function claimNext(skip: string[] = [], onlyWikis: string[] | null = null): Promise<RunRow | null> {
  try {
    const { rows } = await db().query<RunRow>(
      `update app.agent_run set status = 'running', started_at = now()
       where id = (select id from app.agent_run where status = 'queued' and not (id = any($1))
                     and ($2::text[] is null or wiki_id = any($2))
                   order by created_at, id for update skip locked limit 1)
       returning *`,
      [skip, onlyWikis],
    )
    return rows[0] ?? null
  } catch (e) {
    // agent_run_one_running: another worker has a run going.
    if ((e as { code?: string }).code === '23505') return null
    throw e
  }
}

/** Puts a claimed run back in the queue (its wiki's lease was taken). */
export async function unclaim(id: string) {
  await db().query(`update app.agent_run set status = 'queued', started_at = null where id = $1 and status = 'running'`, [id])
}

export interface RunUpdate {
  status?: AgentRunStatus
  reason?: string | null
  summary?: string | null
  warnings?: RunWarning[]
  files?: RunFile[]
  change_id?: string | null
  model?: string
  auth?: 'subscription' | 'api_key' | null
  image?: string | null
  runtime?: 'sdk' | 'fake'
  turns?: number
  tool_calls?: number
  input_tokens?: number
  output_tokens?: number
  cache_read_tokens?: number
  cache_write_tokens?: number
  cost_usd_estimate?: number | null
  ended_at?: Date
}

export async function updateRun(id: string, u: RunUpdate, client: Db = db(), onlyIfStatus?: AgentRunStatus) {
  const keys = Object.keys(u) as (keyof RunUpdate)[]
  if (!keys.length) return 0
  const json = new Set(['warnings', 'files'])
  const sets = keys.map((k, i) => `${k} = $${i + 2}`)
  const vals = keys.map((k) => (json.has(k) ? JSON.stringify(u[k]) : u[k]))
  const guard = onlyIfStatus ? ` and status = $${keys.length + 2}` : ''
  const { rowCount } = await client.query(`update app.agent_run set ${sets.join(', ')} where id = $1${guard}`, [
    id,
    ...vals,
    ...(onlyIfStatus ? [onlyIfStatus] : []),
  ])
  return rowCount ?? 0
}

/** Marks a cancel. A queued run is cancelled at once (true); a running one is stopped by its worker. */
export async function requestCancel(id: string): Promise<'cancelled' | 'requested' | 'final'> {
  const client = await db().connect()
  try {
    await client.query('begin')
    const { rows } = await client.query<{ status: AgentRunStatus }>('select status from app.agent_run where id = $1 for update', [id])
    const status = rows[0]?.status
    if (status === 'queued') {
      await client.query(`update app.agent_run set status = 'cancelled', reason = 'Run cancelled.', ended_at = now(), cancel_requested = true where id = $1`, [id])
      await client.query('commit')
      return 'cancelled'
    }
    if (status === 'running') {
      await client.query('update app.agent_run set cancel_requested = true where id = $1', [id])
      await client.query(`select pg_notify('agent_run_cancel', $1)`, [id])
      await client.query('commit')
      return 'requested'
    }
    await client.query('commit')
    return 'final'
  } catch (e) {
    await client.query('rollback').catch(() => {})
    throw e
  } finally {
    client.release()
  }
}

export async function cancelRequested(id: string) {
  const { rows } = await db().query<{ cancel_requested: boolean }>('select cancel_requested from app.agent_run where id = $1', [id])
  return !!rows[0]?.cancel_requested
}

/** Runs marked `running` (the sweep checks their leases). */
export async function runningRuns() {
  const { rows } = await db().query<RunRow>(`select * from app.agent_run where status = 'running'`)
  return rows
}

/** Pages the source's last applied run touched (for a re-ingest). */
export async function lastAppliedFiles(sourceId: string, exceptId: string) {
  const { rows } = await db().query<{ files: RunFile[] }>(
    `select files from app.agent_run where source_id = $1 and status = 'applied' and id <> $2 order by ended_at desc limit 1`,
    [sourceId, exceptId],
  )
  return rows[0]?.files ?? []
}

/** Paths with a `page.written` event in this run, and the last op for each. */
export async function writtenPaths(runId: string) {
  const { rows } = await db().query<{ data: RunFile; at: Date }>(
    `select data, at from app.agent_run_event where run_id = $1 and type = 'page.written' order by seq`,
    [runId],
  )
  const out = new Map<string, { op: RunFile['op']; at: Date }>()
  for (const r of rows) out.set(r.data.path, { op: r.data.op, at: r.at })
  return out
}

/** Deletes events of runs that ended more than `days` ago, except `run.ended`. */
export async function pruneEvents(days = 30) {
  const { rowCount } = await db().query(
    `delete from app.agent_run_event e using app.agent_run r
     where e.run_id = r.id and r.ended_at < now() - make_interval(days => $1) and e.type <> 'run.ended'`,
    [days],
  )
  return rowCount ?? 0
}

// ---- worker heartbeat ----

export async function beat(id: string, mode: 'inline' | 'separate') {
  await db().query(
    `insert into app.agent_worker (id, mode, pid, beat_at) values ($1, $2, $3, now())
     on conflict (id) do update set beat_at = now(), mode = excluded.mode, pid = excluded.pid`,
    [id, mode, process.pid],
  )
}

export async function dropWorker(id: string) {
  await db().query('delete from app.agent_worker where id = $1', [id])
}

/** True if any worker beat in the last minute. */
export async function workerAlive() {
  const { rows } = await db().query(`select 1 from app.agent_worker where beat_at > now() - interval '60 seconds' limit 1`)
  return rows.length > 0
}
