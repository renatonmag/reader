// What every ingest kind shares (F3 URL, F4 PDF, F5 text): the wiki's lease,
// one deadline that the client going away also trips, the change and row
// through `sourceStore.addSource`, and the front-matter and activity formats.
import type { IngestProgress, SourceSummary } from '../../../shared/types'
import type pg from 'pg'
import { enqueueInTx } from '../../lib/agent'
import { WikiError, wikiAt, type Lease } from '../../lib/wiki'
import { sourceStore, type NewSource } from '../sources'

export interface IngestOptions {
  onProgress?: (p: IngestProgress) => void
  /** Aborts the ingest (client went away). Nothing is saved after it fires. */
  signal?: AbortSignal
  /** Test hook: runs after the blobs are stored, before the change. */
  afterBlobs?: () => Promise<void> | void
  /** Test hook: runs after the change is journaled, before any file is written. A throw acts like a crash. */
  afterJournal?: () => void
  /** Test hook: runs after the files are written, before the change and row are recorded. A throw acts like a crash. */
  afterApply?: () => Promise<void> | void
  now?: Date
  /** F6: enqueue an ingest run in the same transaction (URL and PDF sources). Default true. */
  run?: boolean
}

export interface IngestSession {
  /** Fires on the deadline, when the client goes away, or if the lease is lost. */
  signal: AbortSignal
  /** Throws the abort reason if the session was aborted. */
  checkAborted(): void
  /**
   * Writes the source and records its row. From here on the client going
   * away no longer aborts anything: the source is complete.
   */
  add(src: NewSource, now: Date, hooks?: Pick<IngestOptions, 'afterJournal' | 'afterApply'>): Promise<SourceSummary>
  /** Call in `finally`: releases the wiki's lease. */
  end(): Promise<void>
}

/** Takes the wiki's lease (or throws `409 busy` / `409 run_active`) and starts the deadline; `timeout` makes the error it ends with. */
export async function startIngest(wikiId: string, budgetMs: number, timeout: () => WikiError, clientSignal?: AbortSignal): Promise<IngestSession> {
  const lease: Lease = await wikiAt(wikiId).lock({ kind: 'ingest' })
  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(timeout()), budgetMs)
  const onClientAbort = () => deadline.abort(new WikiError(499, 'cancelled', 'Cancelled.'))
  const onLeaseLost = () => deadline.abort(lease.signal.reason)
  clientSignal?.addEventListener('abort', onClientAbort, { once: true })
  lease.signal.addEventListener('abort', onLeaseLost, { once: true })
  if (clientSignal?.aborted) onClientAbort()
  const detach = () => {
    clearTimeout(timer)
    clientSignal?.removeEventListener('abort', onClientAbort)
  }

  return {
    signal: deadline.signal,
    checkAborted() {
      const s = deadline.signal
      if (s.aborted) throw s.reason instanceof WikiError ? s.reason : timeout()
    },
    async add(src, now, hooks) {
      detach()
      return sourceStore.addSource(lease, src, now, hooks)
    },
    async end() {
      detach()
      lease.signal.removeEventListener('abort', onLeaseLost)
      await lease.release()
    },
  }
}

/** `409 duplicate` with the earlier source, as the client's duplicate actions expect. */
export function duplicateError(s: SourceSummary, field?: string) {
  return Object.assign(new WikiError(409, 'duplicate', `Already added on ${s.createdAt.slice(0, 10)} as ${s.path}.`, field), {
    extra: { sourceId: s.id, path: s.path, fetchedAt: s.createdAt, title: s.title },
  })
}

const yaml = (v: string) => JSON.stringify(v)

/** YAML front matter; strings JSON-quoted, `undefined` fields left out, `null` written as null. */
export function frontMatter(fields: [string, string | number | null | undefined][]) {
  const lines = fields
    .filter((f): f is [string, string | number | null] => f[1] !== undefined)
    .map(([k, v]) => `${k}: ${v === null ? 'null' : typeof v === 'number' ? v : yaml(v)}`)
  return `---\n${lines.join('\n')}\n---\n`
}

/** The activity title for a new source. */
export const sourceActivityTitle = (title: string) => `Add source: ${title.replace(/\s+/g, ' ')}`

/** Activity details without the empty fields. */
export function sourceDetails(fields: Record<string, string | number | null | undefined>) {
  return Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== null && v !== undefined && v !== ''))
}

/** `2026-11-26T14:02:11Z` (no milliseconds). */
export const isoSeconds = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z')

/** F6: the auto-enqueue for URL and PDF sources, run in the transaction that inserts the row (none with `run: false`). */
export function autoRun(opts: IngestOptions): NewSource['afterRow'] {
  if (opts.run === false) return undefined
  return async (tx: pg.PoolClient, s: SourceSummary) => {
    if (s.kind === 'text') return null
    const { rows } = await tx.query<{ wiki_id: string; content_hash: string | null }>('select wiki_id, content_hash from app.source where id = $1', [s.id])
    const run = await enqueueInTx(tx, {
      id: s.id,
      wikiId: rows[0]!.wiki_id,
      kind: s.kind,
      wordCount: s.wordCount,
      contentHash: rows[0]!.content_hash,
      instruction: s.instruction,
    })
    return run ? { status: 'queued', runId: run.id } : null
  }
}
