// The worker (PRD *The worker*): claims the oldest queued run, takes its
// wiki's lease, runs it, and loops. Woken by `NOTIFY agent_run`, polls every
// 5 s as a fallback. Plain Node: it runs in Nitro (`inline`) or on its own
// (`npm run agent:worker`). Also the crash sweep (PRD *Crashes*).
import { existsSync } from 'node:fs'
import { getPool } from '../../utils/db'
import { contentHash } from '../../utils/sources'
import { WikiBusyError } from '../wiki/errors'
import { removeTree } from '../wiki/files'
import { newId, runDir, wikiDir } from '../wiki/layout'
import { wikiAt } from '../wiki'
import { agentImage, agentRuntime, sdkVersion, credentials, workerMode } from './config'
import { DockerRunner, killContainer, labelledContainers, sandboxProblem } from './docker-runner'
import { FakeRunner } from './fake-runner'
import { subscribe } from './notify'
import { executeRun, logDiscarded } from './run'
import type { AgentRunner } from './runner'
import { appendEvent, beat, claimNext, dropWorker, pruneEvents, runningRuns, unclaim, updateRun } from './store'
import { removeRunDir, runDirIds } from './workspace'

export function makeRunner(): AgentRunner {
  return agentRuntime() === 'sdk' ? new DockerRunner() : new FakeRunner()
}

export interface WorkerHandle {
  readonly id: string
  /** Resolves when the current run (if any) has ended. */
  idle(): Promise<void>
  stop(): Promise<void>
}

let current: WorkerHandle | null = null

/** The worker started in this process, if any. */
export const localWorker = () => current

/**
 * Starts the loop. `runnerFactory` lets tests pick a runner per run; the
 * default reads `AGENT_RUNTIME` each time.
 */
export function startWorker(
  opts: {
    mode: 'inline' | 'separate'
    runnerFactory?: () => AgentRunner
    pollMs?: number
    sweepMs?: number
    /** Tests: only claim runs of these wikis (another dev worker on the same database keeps its own). */
    onlyWikis?: () => string[]
  } = { mode: 'inline' },
): WorkerHandle {
  if (current) return current
  const id = `${opts.mode}-${newId()}`
  const pollMs = opts.pollMs ?? 5000
  const sweepMs = opts.sweepMs ?? 60_000
  let stopped = false
  let running: Promise<void> | null = null
  let wake: (() => void) | null = null
  const kick = () => wake?.()
  const unsub = subscribe('agent_run', kick)

  const heartbeat = setInterval(() => void beat(id, opts.mode).catch(() => {}), 20_000)
  heartbeat.unref()
  void beat(id, opts.mode).catch(() => {})
  const sweep = () => (opts.onlyWikis ? Promise.resolve() : sweepRuns())
  const sweeper = setInterval(() => void sweep().catch((e) => console.error('[agent] sweep failed:', e)), sweepMs)
  sweeper.unref()

  async function tick() {
    const skip: string[] = []
    for (;;) {
      if (stopped) return
      const run = await claimNext(skip, opts.onlyWikis?.() ?? null)
      if (!run) return
      // A wiki this worker can't see (another checkout on the same database): leave it for its own worker.
      if (!existsSync(wikiDir(run.wiki_id))) {
        await unclaim(run.id)
        skip.push(run.id)
        continue
      }
      let lease
      try {
        lease = await wikiAt(run.wiki_id).lock({ kind: 'run', id: run.id })
      } catch (e) {
        if (e instanceof WikiBusyError) {
          // An ingest on that wiki is finishing: back in the queue, try the next one.
          await unclaim(run.id)
          skip.push(run.id)
          continue
        }
        await unclaim(run.id)
        throw e
      }
      try {
        await executeRun(run, lease, { runner: (opts.runnerFactory ?? makeRunner)() })
      } catch (e) {
        console.error(`[agent] run ${run.id} crashed the worker loop:`, e)
        await lease.release().catch(() => {})
      }
      skip.length = 0
    }
  }

  const loop = async () => {
    await sweep().catch((e) => console.error('[agent] sweep failed:', e))
    while (!stopped) {
      running = tick().catch((e) => console.error('[agent] worker tick failed:', e))
      await running
      running = null
      if (stopped) break
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, pollMs)
        t.unref()
        wake = () => {
          clearTimeout(t)
          resolve()
        }
      })
      wake = null
    }
  }
  void loop()

  current = {
    id,
    idle: async () => {
      while (running) await running
    },
    async stop() {
      stopped = true
      kick()
      unsub()
      clearInterval(heartbeat)
      clearInterval(sweeper)
      await running
      await dropWorker(id).catch(() => {})
      current = null
    },
  }
  return current
}

/**
 * The crash sweep: `running` runs whose lease is gone become `applied` (if
 * their change made it into the log) or `failed`; containers and run
 * directories without a running run are removed; old events are pruned.
 */
export async function sweepRuns() {
  const db = getPool()
  for (const r of await runningRuns()) {
    const { rows: lease } = await db.query(
      `select 1 from app.wiki_lock where wiki_id = $1 and holder_kind = 'run' and holder_id = $2 and expires_at > now()`,
      [r.wiki_id, r.id],
    )
    if (lease.length) continue
    const { rows: applied } = await db.query<{ id: string; title: string; files: unknown; details: { warnings?: unknown } }>(
      `select id, title, files, details from app.wiki_activity where wiki_id = $1 and kind = 'run.applied' and details->>'runId' = $2 limit 1`,
      [r.wiki_id, r.id],
    )
    const hit = applied[0]
    if (hit) {
      await updateRun(r.id, { status: 'applied', change_id: hit.id, summary: hit.title, files: hit.files as never, ended_at: new Date() }, undefined, 'running')
      if (r.source_id && r.source_hash) await db.query('update app.source set ingested_hash = $3, ingested_run_id = $2 where id = $1', [r.source_id, r.id, r.source_hash])
      await appendEvent(r.id, { type: 'run.ended', data: { status: 'applied', summary: hit.title, activityId: hit.id, files: hit.files as never, warnings: [], durationMs: 0, tokens: { input: r.input_tokens, output: r.output_tokens, cacheRead: r.cache_read_tokens, cacheWrite: r.cache_write_tokens } } })
    } else {
      const reason = 'The worker stopped during this run.'
      const n = await updateRun(r.id, { status: 'failed', reason, ended_at: new Date() }, undefined, 'running')
      if (n) {
        const { rows: src } = await db.query<{ title: string }>('select title from app.source where id = $1', [r.source_id])
        await logDiscarded(r, 'failed', reason, src[0]?.title ?? null)
        await appendEvent(r.id, { type: 'run.ended', data: { status: 'failed', reason, warnings: [], durationMs: 0, tokens: { input: r.input_tokens, output: r.output_tokens, cacheRead: r.cache_read_tokens, cacheWrite: r.cache_write_tokens } } })
      }
    }
    removeRunDir(r.id)
    removeTree(runDir(r.id))
  }

  const { rows: live } = await db.query<{ id: string }>(`select id from app.agent_run where status = 'running'`)
  const liveIds = new Set(live.map((r) => r.id))
  for (const id of runDirIds()) if (!liveIds.has(id)) removeRunDir(id)
  if (agentRuntime() === 'sdk') {
    for (const id of await labelledContainers()) if (!liveIds.has(id)) await killContainer(id)
  }
  await pruneEvents().catch(() => {})
}

/** URL and PDF sources added before F6 have no content hash: set it from their file (sources are immutable). */
export async function backfillContentHashes() {
  const db = getPool()
  const { rows } = await db.query<{ id: string; wiki_id: string; path: string }>(
    `select s.id, s.wiki_id, s.path from app.source s join app.wiki w on w.id = s.wiki_id
     where s.content_hash is null and s.kind in ('url', 'pdf') and w.deleted_at is null limit 500`,
  )
  let n = 0
  for (const r of rows) {
    const md = await wikiAt(r.wiki_id).read(r.path)
    if (md === null) continue
    await db.query('update app.source set content_hash = $2 where id = $1 and content_hash is null', [r.id, contentHash(md)])
    n++
  }
  return n
}

/** Boot checks for `sdk` runs: credentials, the sandbox, and the single-owner rule. */
export async function bootChecks() {
  if (agentRuntime() !== 'sdk') return
  const cred = credentials()
  if (!cred) console.warn('[agent] AGENT_RUNTIME=sdk but neither CLAUDE_CODE_OAUTH_TOKEN nor ANTHROPIC_API_KEY is set: runs will fail.')
  const problem = await sandboxProblem()
  if (problem) console.warn(`[agent] ${problem}`)
  else console.info(`[agent] Sandbox ready: ${agentImage()} (SDK ${sdkVersion()}).`)
  if (cred?.kind === 'subscription') {
    const { rows } = await getPool().query<{ n: string }>('select count(*) as n from app."user"')
    if (Number(rows[0]!.n) > 1) {
      console.warn('[agent] Runs use a Claude subscription token, but there is more than one account. Subscription auth is for the single owner only; switch to ANTHROPIC_API_KEY before opening the app to others.')
    }
  }
}

export { workerMode }
