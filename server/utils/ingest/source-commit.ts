// What every ingest kind shares (F3 URL, F4 PDF, F5 text): the per-wiki lock,
// one deadline that the client going away also trips, the commit and row
// through `sourceStore.commitAndRecord`, background maintenance, and the
// front-matter and commit-message formats.
import type { IngestProgress, SourceSummary } from '../../../shared/types'
import { sourceStore, type NewSource } from '../sources'
import { tryLockWiki } from '../wiki-locks'
import { BranchMovedError, wikiRepo } from '../wiki-repo'
import { WikiError } from '../wikis'

export interface IngestOptions {
  onProgress?: (p: IngestProgress) => void
  /** Aborts the ingest (client went away). Nothing is committed after it fires. */
  signal?: AbortSignal
  /** Test hook: runs after the blobs are stored, before the commit. */
  afterBlobs?: () => Promise<void> | void
  /** Test hook: runs after the commit, before the row insert. */
  afterCommit?: () => Promise<void> | void
  now?: Date
}

export interface IngestSession {
  /** Fires on the deadline or when the client goes away. */
  signal: AbortSignal
  /** Throws the abort reason if the session was aborted. */
  checkAborted(): void
  /**
   * Commits the source and records its row. From here on the client going away
   * no longer aborts anything: the source is complete. Afterwards the repo is
   * packed in the background, still holding the lock (F3.8, F3.14).
   */
  commit(src: NewSource, now: Date, afterCommit?: () => Promise<void> | void): Promise<SourceSummary>
  /** Call in `finally`: releases the lock unless the commit handed it to maintenance. */
  end(): void
}

/** Takes the wiki's lock (or throws `409 busy`) and starts the deadline; `timeout` makes the error it ends with. */
export function startIngest(wikiId: string, budgetMs: number, timeout: () => WikiError, clientSignal?: AbortSignal): IngestSession {
  const release = tryLockWiki(wikiId)
  if (!release) throw new WikiError(409, 'busy', 'Another source is being added to this wiki. Try again in a moment.')
  let handedOff = false
  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(timeout()), budgetMs)
  const onClientAbort = () => deadline.abort(new WikiError(499, 'cancelled', 'Cancelled.'))
  clientSignal?.addEventListener('abort', onClientAbort, { once: true })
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
    async commit(src, now, afterCommit) {
      detach()
      const summary = await sourceStore.commitAndRecord(wikiId, src, now, afterCommit).catch((e) => {
        if (e instanceof BranchMovedError) throw new WikiError(409, 'busy', 'Another change landed on this wiki. Try again in a moment.')
        throw e
      })
      handedOff = true
      void wikiRepo
        .maintain(wikiId)
        .catch((e) => console.warn(`[sources] git maintenance failed for ${wikiId}:`, e))
        .finally(release)
      return summary
    },
    end() {
      detach()
      if (!handedOff) release()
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

/** `Add source: <title>`, a blank line, then `Key: value` trailers (git's format, read by F13). */
export function sourceCommitMessage(title: string, trailers: [string, string | null | undefined][]) {
  return [
    `Add source: ${title.replace(/\n/g, ' ').slice(0, 200)}`,
    '',
    ...trailers.filter((t): t is [string, string] => !!t[1]).map(([k, v]) => `${k}: ${v.replace(/\n/g, ' ')}`),
    '',
  ].join('\n')
}

/** `2026-11-26T14:02:11Z` (no milliseconds). */
export const isoSeconds = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z')
