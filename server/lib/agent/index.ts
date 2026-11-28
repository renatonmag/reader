// The agent run library (F6): the only code that starts, reads or stops runs.
// Routes and the source ingest go through this file. Plain Node.
// See docs/PRD F6 Agent Ingest Run.md.
import type pg from 'pg'
import type { AgentRun, DraftPage } from '../../../shared/types'
import { getPool } from '../../utils/db'
import { WikiError } from '../wiki/errors'
import { agentRuntime, credentials, workerMode } from './config'
import { sandboxProblem } from './docker-runner'
import { limits } from './limits'
import { logDiscarded } from './run'
import { activeRunFor, appendEvent, apiRun, getRun, insertRun, listEvents, listRuns, requestCancel, workerAlive, writtenPaths } from './store'
import { localWorker } from './worker'
import { readDraft, runPaths } from './workspace'

export { closeListener, subscribe } from './notify'
export { backfillContentHashes, bootChecks, localWorker, startWorker, sweepRuns } from './worker'
export { agentRuntime, workerMode } from './config'
export { limits } from './limits'
export { getRun, listEvents } from './store'

interface SourceForRun {
  id: string
  wiki_id: string
  kind: 'url' | 'pdf' | 'text'
  word_count: number
  content_hash: string | null
  instruction: string | null
}

const unconfigured = () => new WikiError(503, 'agent_unconfigured', 'Connect Claude: run `claude setup-token` and add the token to .env.')

/** Refusals that depend only on the source (PRD *Errors*): too long, empty. */
export function sourceProblem(s: Pick<SourceForRun, 'kind' | 'word_count'>): WikiError | null {
  if (s.word_count > limits().sourceWords) {
    return new WikiError(422, 'too_long', `Sources over ${limits().sourceWords.toLocaleString('en-US')} words need chunked ingest, which isn’t built yet.`)
  }
  if (s.kind === 'text' && s.word_count === 0) return new WikiError(422, 'empty_source', 'Write or paste something first.')
  return null
}

/** Refusals that depend on the setup: credentials, the sandbox, a worker to pick the run up. */
export async function setupProblem(): Promise<WikiError | null> {
  if (agentRuntime() === 'sdk') {
    if (!credentials()) return unconfigured()
    const p = await sandboxProblem()
    if (p) return new WikiError(503, 'sandbox_unavailable', 'The agent sandbox isn’t ready: start Docker, then run `npm run agent:image`.')
  }
  if (localWorker()) return null
  if (!(await workerAlive())) return new WikiError(503, 'worker_off', 'The agent isn’t running.')
  return null
}

async function sourceRow(wikiId: string, sourceId: string, db: pg.Pool | pg.PoolClient = getPool()) {
  const { rows } = await db.query<SourceForRun>(
    'select id, wiki_id, kind, word_count, content_hash, instruction from app.source where wiki_id = $1 and id = $2',
    [wikiId, sourceId],
  )
  return rows[0] ?? null
}

/** `POST /api/wikis/:id/runs`: enqueues an ingest run for a source, or throws a `WikiError`. */
export async function enqueueIngest(wikiId: string, input: { sourceId: string; instruction?: string; retryOf?: string }): Promise<AgentRun> {
  const src = await sourceRow(wikiId, input.sourceId)
  if (!src) throw new WikiError(404, 'not_found', 'That source isn’t in this wiki.')
  const active = await activeRunFor(src.id)
  if (active) throw Object.assign(new WikiError(409, 'run_queued', 'The agent is already on this source.'), { extra: { runId: active.id } })
  const problem = sourceProblem(src) ?? (await setupProblem())
  if (problem) throw problem
  if (input.retryOf) {
    const prev = await getRun(input.retryOf, wikiId)
    if (!prev || prev.source_id !== src.id) throw new WikiError(404, 'not_found', 'That run isn’t in this wiki.')
  }
  const row = await insertRun({
    wikiId,
    sourceId: src.id,
    sourceHash: src.content_hash,
    instruction: input.instruction?.trim() || src.instruction,
    retryOf: input.retryOf ?? null,
  })
  return apiRun((await getRun(row.id))!)
}

/**
 * F3/F4 auto-enqueue: inside the transaction that inserts the source row.
 * Returns null (and enqueues nothing) when the source can't be run as is.
 */
export async function enqueueInTx(tx: pg.PoolClient, src: { id: string; wikiId: string; kind: 'url' | 'pdf'; wordCount: number; contentHash: string | null; instruction: string | null }) {
  if (workerMode() === 'off' && !localWorker()) return null
  if (sourceProblem({ kind: src.kind, word_count: src.wordCount })) return null
  const row = await insertRun({ wikiId: src.wikiId, sourceId: src.id, sourceHash: src.contentHash, instruction: src.instruction }, tx)
  return { id: row.id, status: row.status }
}

export async function runForWiki(wikiId: string, runId: string) {
  const r = await getRun(runId, wikiId)
  if (!r) throw new WikiError(404, 'not_found', 'That run isn’t in this wiki.')
  return r
}

export async function getApiRun(wikiId: string, runId: string) {
  return apiRun(await runForWiki(wikiId, runId))
}

export const runsOf = (wikiId: string, opts: { limit?: number; before?: string } = {}) => listRuns(wikiId, opts)

export async function cancelRun(wikiId: string, runId: string) {
  const r = await runForWiki(wikiId, runId)
  const res = await requestCancel(r.id)
  if (res === 'cancelled') {
    // A queued run never started: nothing to clean up, but the log and the card say so.
    const { rows } = await getPool().query<{ title: string }>('select title from app.source where id = $1', [r.source_id])
    await logDiscarded(r, 'cancelled', 'Run cancelled.', rows[0]?.title ?? null)
    await appendEvent(r.id, {
      type: 'run.ended',
      data: { status: 'cancelled', reason: 'Run cancelled.', warnings: [], durationMs: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
    })
  }
  return res
}

/** F6.19: a page from a running run's copy, or `404`. */
export async function draftPage(wikiId: string, runId: string, path: string): Promise<DraftPage> {
  const r = await runForWiki(wikiId, runId)
  const notFound = new WikiError(404, 'not_found', 'There’s no draft of that page.')
  if (r.status !== 'running') throw notFound
  const written = (await writtenPaths(r.id)).get(path)
  if (!written) throw notFound
  if (written.op === 'delete') return { path, markdown: '', op: 'delete', updatedAt: written.at.toISOString() }
  const d = readDraft(runPaths(r.id).wiki, path)
  if (!d) throw notFound
  return { path, markdown: d.markdown, op: written.op, updatedAt: d.mtime.toISOString() }
}

export const eventsAfter = listEvents
