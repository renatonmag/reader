// One run on the host (PRD *Inside a run (host side)* and *Finishing a run*):
// copy the wiki, start the model proxy, run the agent, map its messages to
// events, then diff the copy, filter it, stage it, check it and apply it as
// one `run.applied` change. Always cleans up in `finally`.
import type { RunFile, RunWarning } from '../../../shared/types'
import { getPool } from '../../utils/db'
import { activityTitle, insertActivity } from '../wiki/activity'
import { ChangeRuleError } from '../wiki/errors'
import { removeTree } from '../wiki/files'
import { newId, runDir } from '../wiki/layout'
import { wikiAt, type Lease } from '../wiki'
import { agentModel, credentials, upstream } from './config'
import { MessageMapper, resultReason, type RunEventInput } from './events'
import { limits as readLimits } from './limits'
import { startModelProxy, type ModelProxy } from './model-proxy'
import { subscribe } from './notify'
import { checkPage, fixIndex, schemaPageTypes, summaryLine } from './page-checks'
import { ingestTask, systemPrompt } from './prompt'
import { RunFailure, type AgentRunner, type SDKMessage } from './runner'
import { appendEvent, cancelRequested, lastAppliedFiles, updateRun, type RunRow } from './store'
import {
  copyWiki,
  diffCopy,
  filterChanges,
  makeRunDir,
  readCopy,
  removeRunDir,
  scanPages,
  scanTree,
  treeBytes,
  type Hashes,
} from './workspace'

/** Why a run was stopped from the host. */
class Stop extends Error {
  constructor(
    readonly status: 'failed' | 'cancelled',
    message: string,
  ) {
    super(message)
  }
}

interface Outcome {
  status: 'applied' | 'discarded' | 'failed' | 'cancelled'
  reason?: string | null
  summary?: string | null
  activityId?: string | null
  files?: RunFile[]
  /** `run.discarded` is already in the log (the stage wrote it). */
  logged?: boolean
}

const SOURCE_GONE = 'The source was deleted before the agent could read it.'

/** Logs `run.discarded` for a run that applied nothing (failed, cancelled, discarded, crashed). */
export async function logDiscarded(run: Pick<RunRow, 'id' | 'wiki_id' | 'source_id'>, status: string, reason: string, sourceTitle: string | null) {
  const label = status === 'cancelled' ? 'Run cancelled' : status === 'failed' ? 'Run failed' : 'Run discarded'
  await insertActivity(getPool(), {
    id: newId(),
    wikiId: run.wiki_id,
    at: new Date().toISOString(),
    kind: 'run.discarded',
    actor: 'agent',
    title: activityTitle(sourceTitle ? `${label}: ${sourceTitle}` : label),
    details: { runId: run.id, status, reason, sourceId: run.source_id },
    files: [],
  })
}

export interface ExecuteOptions {
  runner: AgentRunner
  /** Test hook: called after the copy is diffed, before anything is staged. */
  beforeApply?: () => Promise<void> | void
}

/**
 * Runs a claimed run to its end. The caller has set it `running` and taken
 * the wiki's run lease; this releases it.
 */
export async function executeRun(run: RunRow, lease: Lease, opts: ExecuteOptions): Promise<Outcome> {
  const lim = readLimits()
  const started = Date.now()
  const runner = opts.runner
  const wiki = wikiAt(run.wiki_id)
  const emit = (e: RunEventInput) => appendEvent(run.id, e)
  const warnings: RunWarning[] = []
  const mapper = new MessageMapper((n) => n <= lim.toolCalls)
  let proxy: ModelProxy | null = null
  let sourceTitle: string | null = null
  let outcome: Outcome

  const stop = new AbortController()
  const fail = (status: 'failed' | 'cancelled', why: string) => {
    if (!stop.signal.aborted) stop.abort(new Stop(status, why))
  }
  const deadline = setTimeout(() => fail('failed', `The run hit its time limit of ${Math.round(lim.wallMs / 60000)} minutes.`), lim.wallMs)
  const onLease = () => fail('failed', 'The run lost its lock on the wiki.')
  lease.signal.addEventListener('abort', onLease, { once: true })
  const unsubscribe = subscribe('agent_run_cancel', (id) => id === run.id && fail('cancelled', 'Run cancelled.'))
  const cancelPoll = setInterval(() => void cancelRequested(run.id).then((c) => c && fail('cancelled', 'Run cancelled.'), () => {}), 2000)
  cancelPoll.unref()

  let textTimer: NodeJS.Timeout | null = null
  const flushText = async () => {
    for (const e of mapper.flushText()) await emit(e)
  }

  try {
    await emit({ type: 'run.status', data: { status: 'running', detail: runner.name === 'sdk' ? 'Starting the sandbox' : 'Starting' } })
    const source = run.source_id ? await getSource(run.wiki_id, run.source_id) : null
    if (!source) throw new Stop('failed', SOURCE_GONE)
    sourceTitle = source.title

    const cred = credentials()
    if (runner.name === 'sdk' && !cred) throw new Stop('failed', 'Connect Claude: run `claude setup-token` and add the token to .env.')
    await updateRun(run.id, {
      model: agentModel(),
      runtime: runner.name,
      image: runner.image,
      auth: runner.name === 'sdk' ? cred!.kind : null,
    })

    const dir = makeRunDir(run.id)
    const before = copyWiki(run.wiki_id, dir.wiki)
    let pages = scanPages(dir.wiki)

    if (runner.name === 'sdk') {
      proxy = await startModelProxy(dir.sock, {
        credentials: cred!,
        model: agentModel(),
        maxRequests: lim.modelRequests,
        upstream: upstream(),
        onRefused: (why) => void emit({ type: 'run.note', data: { text: why } }),
      })
    }

    const [schema, index] = await Promise.all([wiki.read('SCHEMA.md'), wiki.read('index.md')])
    const reingest = run.source_id && run.source_hash && source.ingestedHash && source.ingestedHash !== run.source_hash ? await lastAppliedFiles(run.source_id, run.id) : []
    const input = {
      prompt: ingestTask(source, { instruction: run.instruction, inlineWords: lim.inlineSourceWords, reingest }),
      systemPrompt: systemPrompt(schema, index),
      model: agentModel(),
      limits: { turns: lim.turns, budgetUsd: lim.budgetUsd },
    }

    textTimer = setInterval(() => void flushText().catch(() => {}), lim.textCoalesceMs)
    const signal = stop.signal
    try {
      for await (const msg of runner.run({ runId: run.id, runDir: dir.dir, input }, signal)) {
        if (signal.aborted) break
        const { events, toolResults, capHit } = mapper.map(msg as SDKMessage)
        for (const e of events) await emit(e)
        if (capHit) {
          fail('failed', `The run hit its limit of ${lim.toolCalls} tool calls before finishing.`)
          break
        }
        if (toolResults.length) {
          // What the tool changed in the copy: the run card's live *Pages* list.
          const now = scanPages(dir.wiki)
          for (const [p, h] of now) {
            if (pages.get(p) !== h) await emit({ type: 'page.written', data: { path: p, op: before.has(p) ? 'update' : 'add' } })
          }
          for (const p of pages.keys()) if (!now.has(p)) await emit({ type: 'page.written', data: { path: p, op: 'delete' } })
          pages = now
        }
        if (msg.type === 'result') break
      }
    } catch (e) {
      if (!signal.aborted) throw e
    }
    if (textTimer) clearInterval(textTimer)
    textTimer = null
    await flushText()
    if (stop.signal.aborted) throw stop.signal.reason

    const result = mapper.state.result
    if (result?.permission_denials?.length) {
      const tools = [...new Set(result.permission_denials.map((d) => d.tool_name))].join(', ')
      await emit({ type: 'run.note', data: { text: `Denied tool calls: ${tools}` } })
    }
    if (!result) throw new Stop('failed', 'The agent stopped without finishing.')
    if (result.subtype !== 'success' || result.is_error) throw new Stop('failed', resultReason(result, lim))

    await opts.beforeApply?.()
    outcome = await finish({ run, lease, before, copy: dir.wiki, sourceTitle: source.title, warnings, emit, mapper, lim, cost: result.total_cost_usd ?? null })
  } catch (e) {
    const err = e instanceof Stop ? e : stop.signal.aborted && stop.signal.reason instanceof Stop ? stop.signal.reason : null
    if (err) outcome = { status: err.status, reason: err.message }
    else if (e instanceof RunFailure) {
      if (e.log) console.warn(`[agent] run ${run.id} log:\n${e.log.slice(-4000)}`)
      outcome = { status: 'failed', reason: e.message }
    } else {
      console.error(`[agent] run ${run.id} failed:`, e)
      outcome = { status: 'failed', reason: 'Something went wrong in the run.' }
    }
  } finally {
    if (textTimer) clearInterval(textTimer)
    clearTimeout(deadline)
    clearInterval(cancelPoll)
    unsubscribe()
    lease.signal.removeEventListener('abort', onLease)
    await proxy?.close().catch(() => {})
    removeRunDir(run.id)
  }

  const t = mapper.state.tokens
  const counters = {
    turns: mapper.state.turns,
    tool_calls: mapper.state.toolCalls,
    input_tokens: t.input,
    output_tokens: t.output,
    cache_read_tokens: t.cacheRead,
    cache_write_tokens: t.cacheWrite,
    cost_usd_estimate: mapper.state.result?.total_cost_usd ?? null,
  }
  try {
    if (outcome.status !== 'applied') {
      // Drop the stage (if any) and log why; the live wiki is as it was.
      removeTree(runDir(run.id))
      if (!outcome.logged) await logDiscarded(run, outcome.status, outcome.reason ?? '', sourceTitle)
      await updateRun(run.id, { status: outcome.status, reason: outcome.reason ?? null, summary: outcome.summary ?? null, warnings, ended_at: new Date(), ...counters }, undefined, 'running')
    } else {
      await updateRun(run.id, counters)
    }
  } finally {
    await lease.release().catch(() => {})
  }
  await emit({
    type: 'run.ended',
    data: {
      status: outcome.status,
      summary: outcome.summary ?? null,
      reason: outcome.reason ?? null,
      activityId: outcome.activityId ?? null,
      files: outcome.files ?? [],
      warnings,
      durationMs: Date.now() - started,
      tokens: t,
    },
  })
  return outcome
}

async function getSource(wikiId: string, sourceId: string) {
  const { rows } = await getPool().query<{
    id: string
    title: string
    kind: 'url' | 'pdf' | 'text'
    path: string
    url: string | null
    original: string | null
    word_count: number
    ingested_hash: string | null
  }>('select id, title, kind, path, url, original, word_count, ingested_hash from app.source where wiki_id = $1 and id = $2', [wikiId, sourceId])
  const r = rows[0]
  if (!r) return null
  const markdown = await wikiAt(wikiId).read(r.path)
  if (markdown === null) return null
  return { id: r.id, title: r.title, kind: r.kind, path: r.path, url: r.url, original: r.original, wordCount: r.word_count, markdown, ingestedHash: r.ingested_hash }
}

interface FinishInput {
  run: RunRow
  lease: Lease
  before: Hashes
  copy: string
  sourceTitle: string
  warnings: RunWarning[]
  emit: (e: RunEventInput) => Promise<unknown>
  mapper: MessageMapper
  lim: ReturnType<typeof readLimits>
  cost: number | null
}

/** Steps 1–7 of *Finishing a run*. */
async function finish(f: FinishInput): Promise<Outcome> {
  const { run, lease, before, copy, warnings, emit, lim } = f
  const wiki = wikiAt(run.wiki_id)
  const after = scanTree(copy)
  if (treeBytes(after) > lim.workspaceBytes) throw new Stop('failed', 'The agent wrote too much.')

  // 1–2. Diff, then keep only pages and the index.
  const { kept, ignored } = filterChanges(diffCopy(before, after), after)
  if (ignored.length) {
    const shown = ignored.slice(0, 10).join(', ')
    await emit({ type: 'run.note', data: { text: `Ignored changes to ${shown}${ignored.length > 10 ? ` and ${ignored.length - 10} more` : ''}` } })
  }
  if (kept.length > lim.changedFiles) throw new Stop('failed', 'The run changed too many pages at once.')

  // 3. The storage rules, through a fresh stage.
  const stage = wiki.stage(lease, run.id)
  const puts: { path: string; markdown: string }[] = []
  const deletes: string[] = []
  const warn = async (w: RunWarning) => {
    warnings.push(w)
    await emit({ type: 'run.warning', data: w })
  }
  for (const c of kept) {
    try {
      if (c.op === 'delete') {
        await stage.delete(c.path)
        deletes.push(c.path)
        continue
      }
      const markdown = readCopy(copy, c.path)
      if (Buffer.byteLength(markdown) > lim.pageBytes) {
        await warn({ path: c.path, text: `${c.path}: over ${Math.round(lim.pageBytes / 1024)} KB, so it wasn't saved` })
        continue
      }
      await stage.put(c.path, markdown)
      puts.push({ path: c.path, markdown })
    } catch (e) {
      if (!(e instanceof ChangeRuleError)) throw e
      await warn({ path: c.path, text: `${c.path}: not saved: ${e.message}` })
    }
  }

  // 4. Page checks, as warnings.
  const sources = new Set([...before.keys()].filter((p) => /^raw\/[^/]+\.md$/.test(p)))
  const pageSet = new Set([...before.keys()].filter((p) => p.startsWith('wiki/')))
  for (const p of puts) if (p.path.startsWith('wiki/')) pageSet.add(p.path)
  for (const d of deletes) pageSet.delete(d)
  const schema = await wiki.read('SCHEMA.md')
  const ctx = { pageTypes: schemaPageTypes(schema), sources, pages: pageSet }
  for (const p of puts) {
    if (p.path === 'index.md') continue
    for (const w of checkPage(p.path, p.markdown, ctx)) await warn(w)
  }

  // 5. Index fix-up.
  const pagePuts = puts.filter((p) => p.path.startsWith('wiki/'))
  if (pagePuts.length || deletes.length) {
    const index = puts.find((p) => p.path === 'index.md')?.markdown ?? (await wiki.read('index.md'))
    if (index !== null) {
      const fixed = fixIndex(index, pagePuts, deletes)
      if (fixed) {
        try {
          await stage.put('index.md', fixed.index)
          const what = [
            fixed.added.length ? `added ${fixed.added.join(', ')}` : '',
            fixed.removed.length ? `removed ${fixed.removed.join(', ')}` : '',
          ]
            .filter(Boolean)
            .join('; ')
          await emit({ type: 'run.note', data: { text: `Fixed index.md: ${what}` } })
        } catch (e) {
          if (!(e instanceof ChangeRuleError)) throw e
          await warn({ path: 'index.md', text: `index.md: couldn't be fixed: ${e.message}` })
        }
      }
    }
  }

  // 6. Summary.
  const summary = summaryLine(f.mapper.state.lastText) ?? `Ingest: ${f.sourceTitle}`

  // 7. Apply, with the run and source rows in the same transaction.
  if (!puts.length && !deletes.length) return { status: 'discarded', reason: 'The agent didn’t change any pages.', summary }
  const t = f.mapper.state.tokens
  const details = {
    operation: 'ingest',
    sourceId: run.source_id,
    sourceHash: run.source_hash,
    toolCalls: f.mapper.state.toolCalls,
    turns: f.mapper.state.turns,
    tokens: t,
    costUsdEstimate: f.cost,
    model: agentModel(),
    auth: f.run.auth ?? (credentials()?.kind ?? null),
    warnings,
    ignored,
  }
  const entry = await stage.apply(summary, details, {
    inTx: async (tx, activity) => {
      await updateRun(
        run.id,
        { status: 'applied', summary, warnings, files: activity.files, change_id: activity.id, ended_at: new Date() },
        tx,
        'running',
      )
      if (run.source_id && run.source_hash) {
        await tx.query('update app.source set ingested_hash = $3, ingested_run_id = $2 where id = $1', [run.source_id, run.id, run.source_hash])
      } else if (run.source_id) {
        await tx.query('update app.source set ingested_run_id = $2 where id = $1', [run.source_id, run.id])
      }
    },
  })
  if (!entry) {
    // stage.apply logged `run.discarded` already.
    await updateRun(run.id, { status: 'discarded', reason: 'The agent didn’t change any pages.', summary, warnings, ended_at: new Date() }, undefined, 'running')
    return { status: 'discarded', reason: 'The agent didn’t change any pages.', summary, logged: true }
  }
  return { status: 'applied', summary, activityId: entry.id, files: entry.files }
}
