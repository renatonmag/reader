// F3: a URL becomes a source. Fetch (SSRF-guarded) → extract → convert →
// images → blobs → one commit on main → row → background maintenance.
// The API route calls this today; F6's worker can call it unchanged.
import type { IngestProgress, SourceSummary } from '../../../shared/types'
import { blobName, blobStore } from '../blob-store'
import { readManifest, sourceSlug, sourceStore, newSourceId } from '../sources'
import { BranchMovedError, wikiRepo } from '../wiki-repo'
import { tryLockWiki } from '../wiki-locks'
import { WikiError } from '../wikis'
import { canonicalForm, extractHtml, extractText, normalizeUrl, tidy, type Extracted } from './convert'
import { sniffImage } from './images'
import { checkUrl, safeFetch, timeoutError } from './safe-fetch'

export const LIMITS = {
  htmlBytes: 10 * 1024 * 1024,
  markdownBytes: 1024 * 1024,
  images: 50,
  imageBytes: 5 * 1024 * 1024,
  imagesTotalBytes: 25 * 1024 * 1024,
  budgetMs: 45_000,
  imageConcurrency: 4,
}

export interface IngestUrlInput {
  url: string
  instruction?: string
  allowDuplicate?: boolean
}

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

/** Parses what the owner typed. Adds https:// when there's no scheme. */
export function parseSubmittedUrl(raw: string) {
  const s = raw.trim()
  if (!s || s.length > 4000 || /\s/.test(s)) throw new WikiError(400, 'invalid_url', 'That doesn’t look like a web address.', 'url')
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[^/:]+:\d+(\/|$)/.test(s) ? s : `https://${s}`
  let url: URL
  try {
    url = new URL(withScheme)
  } catch {
    throw new WikiError(400, 'invalid_url', 'That doesn’t look like a web address.', 'url')
  }
  checkUrl(url)
  return normalizeUrl(url)
}

/** Charset from Content-Type, then <meta charset>, then UTF-8. */
function decode(bytes: Buffer, contentType: string) {
  const fromHeader = /charset=["']?([\w-]+)/i.exec(contentType)?.[1]
  const head = bytes.subarray(0, 4096).toString('latin1')
  const fromMeta =
    /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] ?? /<meta[^>]+content=["'][^"']*charset=([\w-]+)/i.exec(head)?.[1]
  for (const label of [fromHeader, fromMeta, 'utf-8']) {
    if (!label) continue
    try {
      return new TextDecoder(label).decode(bytes)
    } catch {
      /* unknown label: try the next */
    }
  }
  return bytes.toString('utf8')
}

function mimeOf(contentType: string, bytes?: Buffer) {
  const mime = contentType.split(';')[0]!.trim()
  if (mime) return mime
  if (bytes?.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf'
  return 'text/html'
}

const yaml = (v: string) => JSON.stringify(v)

function frontMatter(fields: [string, string | number | null | undefined][]) {
  const lines = fields
    .filter((f): f is [string, string | number | null] => f[1] !== undefined)
    .map(([k, v]) => `${k}: ${v === null ? 'null' : typeof v === 'number' ? v : yaml(v)}`)
  return `---\n${lines.join('\n')}\n---\n`
}

interface SavedImages {
  map: Map<string, string | null>
  saved: { name: string; bytes: Buffer }[]
  skipped: number
}

/** Fetches the article's images through the safe fetch, 4 at a time, within the caps. */
async function fetchImages(urls: string[], signal: AbortSignal, onProgress?: (p: IngestProgress) => void): Promise<SavedImages> {
  const map = new Map<string, string | null>()
  const saved: SavedImages['saved'] = []
  let skipped = 0
  let total = 0
  const queue = urls.slice(0, LIMITS.images)
  skipped += urls.length - queue.length
  for (const u of urls.slice(LIMITS.images)) map.set(u, null)
  let done = 0
  const worker = async () => {
    for (let u = queue.shift(); u !== undefined; u = queue.shift()) {
      if (signal.aborted) return
      try {
        if (u.toLowerCase().split('?')[0]!.endsWith('.svg')) throw new Error('svg')
        const res = await safeFetch(new URL(u), {
          accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9,*/*;q=0.1',
          maxBytes: LIMITS.imageBytes,
          signal,
          onHeaders: (type) => {
            if (type.includes('svg')) throw new Error('svg')
          },
        })
        const ext = sniffImage(res.bytes)
        if (!ext || total + res.bytes.length > LIMITS.imagesTotalBytes) throw new Error('rejected')
        total += res.bytes.length
        const name = blobName(res.bytes, ext)
        map.set(u, name)
        if (!saved.some((s) => s.name === name)) saved.push({ name, bytes: res.bytes })
      } catch {
        if (signal.aborted) return
        map.set(u, null)
        skipped++
      }
      done++
      onProgress?.({ step: 'images', detail: `${done} of ${urls.length}` })
    }
  }
  await Promise.all(Array.from({ length: LIMITS.imageConcurrency }, worker))
  return { map, saved, skipped }
}

/**
 * Adds one URL as a source of a wiki the caller has already checked belongs
 * to the owner. Throws `WikiError`s with the PRD's error codes.
 */
export async function ingestUrl(wikiId: string, input: IngestUrlInput, opts: IngestOptions = {}): Promise<SourceSummary> {
  const submitted = parseSubmittedUrl(input.url)
  const instruction = input.instruction?.trim() || null

  const duplicateError = (s: SourceSummary) =>
    Object.assign(new WikiError(409, 'duplicate', `Already added on ${s.createdAt.slice(0, 10)} as ${s.path}.`, 'url'), {
      extra: { sourceId: s.id, path: s.path, fetchedAt: s.createdAt, title: s.title },
    })

  let earlier = await sourceStore.findByUrl(wikiId, submitted.href, canonicalForm(submitted))
  if (earlier && !input.allowDuplicate) throw duplicateError(earlier)

  const release = tryLockWiki(wikiId)
  if (!release) throw new WikiError(409, 'busy', 'Another source is being added to this wiki. Try again in a moment.')
  let releaseLater = false
  // One deadline for everything; the client going away aborts too.
  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(timeoutError()), LIMITS.budgetMs)
  const onClientAbort = () => deadline.abort(new WikiError(499, 'cancelled', 'Cancelled.'))
  opts.signal?.addEventListener('abort', onClientAbort, { once: true })
  if (opts.signal?.aborted) onClientAbort()
  const signal = deadline.signal
  const checkAborted = () => {
    if (signal.aborted) throw signal.reason instanceof WikiError ? signal.reason : timeoutError()
  }

  try {
    opts.onProgress?.({ step: 'fetch', detail: submitted.hostname })
    const page = await safeFetch(submitted, {
      accept: 'text/html,application/xhtml+xml;q=0.9,text/plain;q=0.5,*/*;q=0.1',
      maxBytes: LIMITS.htmlBytes,
      signal,
      onHeaders: (type) => {
        const mime = mimeOf(type)
        if (mime === 'application/pdf') throw new WikiError(415, 'use_pdf_upload', 'This link is a PDF. Download it and use PDF upload.', 'url')
        if (!['text/html', 'application/xhtml+xml', 'text/plain', 'text/markdown', 'text/x-markdown'].includes(mime)) {
          throw new WikiError(415, 'unsupported_type', `This link isn’t a web page (${mime}).`, 'url')
        }
      },
    })
    checkAborted()
    const mime = mimeOf(page.contentType, page.bytes)
    if (mime === 'application/pdf') throw new WikiError(415, 'use_pdf_upload', 'This link is a PDF. Download it and use PDF upload.', 'url')

    opts.onProgress?.({ step: 'extract' })
    const text = decode(page.bytes, page.contentType)
    const isHtml = mime === 'text/html' || mime === 'application/xhtml+xml'
    const extracted: Extracted | null = isHtml ? extractHtml(text, page.url) : extractText(text, page.url)
    if (!extracted) {
      throw new WikiError(
        422,
        'extraction_empty',
        'Couldn’t find an article on this page. It may need JavaScript or a login. Paste the text instead.',
        'url',
      )
    }
    const { meta } = extracted
    const canonical = canonicalForm(new URL(meta.canonicalUrl))
    if (!earlier || input.allowDuplicate) {
      const again = await sourceStore.findByUrl(wikiId, normalizeUrl(page.url).href, canonical)
      if (again && !input.allowDuplicate) throw duplicateError(again)
      earlier = again ?? earlier
    }

    let images: SavedImages = { map: new Map(), saved: [], skipped: 0 }
    if (extracted.imageUrls.length) {
      opts.onProgress?.({ step: 'images', detail: `0 of ${extracted.imageUrls.length}` })
      images = await fetchImages(extracted.imageUrls, signal, opts.onProgress)
      checkAborted()
    }

    const now = opts.now ?? new Date()
    const manifest = await readManifest(wikiId)
    const taken = new Set(manifest.map((e) => e.path.slice('raw/'.length, -'.md'.length)))
    const slug = sourceSlug(meta.title, page.url, taken)
    const id = newSourceId()
    const snapshotOf = input.allowDuplicate && earlier ? earlier.id : null

    const body = tidy(extracted.render(images.map))
    const footer = [
      '---',
      '',
      `Fetched from <${submitted.href}> on ${now.toISOString().slice(0, 10)}.`,
      ...(images.skipped ? ['', `Images not saved: ${images.skipped} (too large or unsupported).`] : []),
    ].join('\n')
    const markdown = `${frontMatter([
      ['source_id', id],
      ['kind', 'url'],
      ['title', meta.title],
      ['url', submitted.href],
      ['canonical_url', canonical],
      ['site_name', meta.siteName],
      ['byline', meta.byline],
      ['published', meta.published],
      ['lang', meta.lang],
      ['fetched_at', now.toISOString().replace(/\.\d{3}Z$/, 'Z')],
      ['word_count', extracted.wordCount],
      ['snapshot_of', snapshotOf],
    ])}\n# ${meta.title.replace(/\n/g, ' ')}\n\n${body}\n\n${footer}\n`
    if (Buffer.byteLength(markdown) > LIMITS.markdownBytes) {
      throw new WikiError(413, 'too_large', 'This page is too long to add (over 1 MB of text).', 'url')
    }

    // Blobs first: the original as fetched (decoded to UTF-8), then the images.
    const original = Buffer.from(text, 'utf8')
    const originalName = blobName(original, isHtml ? 'html' : 'txt')
    await blobStore.put(wikiId, originalName, original)
    for (const img of images.saved) await blobStore.put(wikiId, img.name, img.bytes)
    await opts.afterBlobs?.()
    checkAborted()

    opts.onProgress?.({ step: 'commit' })
    const assets = images.saved.map((s) => s.name)
    const message = [
      `Add source: ${meta.title.replace(/\n/g, ' ').slice(0, 200)}`,
      '',
      `Source-Id: ${id}`,
      'Kind: url',
      `Path: raw/${slug}.md`,
      `Url: ${submitted.href}`,
      `Original: ${originalName}`,
      `Images: ${assets.length} saved, ${images.skipped} skipped`,
      ...(snapshotOf ? [`Snapshot-Of: ${snapshotOf}`] : []),
      '',
    ].join('\n')

    // Past this point the commit happens even if the client goes away: the
    // source is consistent and complete, so there's nothing to roll back.
    opts.signal?.removeEventListener('abort', onClientAbort)
    clearTimeout(timer)
    const summary = await sourceStore
      .commitAndRecord(
        wikiId,
        {
          entry: {
            id,
            kind: 'url',
            path: `raw/${slug}.md`,
            hash: originalName,
            url: submitted.href,
            title: meta.title,
            assets,
            added: now.toISOString().slice(0, 10),
            ...(snapshotOf ? { snapshot_of: snapshotOf } : {}),
          },
          markdown,
          message,
          row: {
            original: originalName,
            title: meta.title,
            site_name: meta.siteName ?? null,
            url: submitted.href,
            canonical_url: canonical,
            word_count: extracted.wordCount,
            image_count: assets.length,
            instruction,
            snapshot_of: snapshotOf,
          },
        },
        now,
        opts.afterCommit,
      )
      .catch((e) => {
        if (e instanceof BranchMovedError) throw new WikiError(409, 'busy', 'Another change landed on this wiki. Try again in a moment.')
        throw e
      })

    // Pack loose objects in the background, still holding the lock (F3.8).
    releaseLater = true
    void wikiRepo
      .maintain(wikiId)
      .catch((e) => console.warn(`[sources] git maintenance failed for ${wikiId}:`, e))
      .finally(release)
    return summary
  } finally {
    clearTimeout(timer)
    opts.signal?.removeEventListener('abort', onClientAbort)
    if (!releaseLater) release()
  }
}
