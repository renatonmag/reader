// F4: an uploaded PDF becomes a source. Two steps:
//   1. `stagePdf`: the upload's bytes are checked and stored in the blob store
//      as `<sha256>.pdf`. Nothing names the blob yet, so it's "staged".
//   2. `ingestPdf`: the staged PDF is read in a worker (pdf-reader.ts),
//      converted (pdf-convert.ts), and committed with its manifest line.
// The API routes call these today; F6's worker can call them unchanged.
import type { SourceSummary } from '../../../shared/types'
import { BLOB_NAME, blobName, blobStore } from '../blob-store'
import { newSourceId, readManifest, sourceSlug, sourceStore } from '../sources'
import { WikiError } from '../wikis'
import { convertPdf } from './pdf-convert'
import { readPdf } from './pdf-reader'
import { duplicateError, frontMatter, isoSeconds, sourceCommitMessage, startIngest, type IngestOptions } from './source-commit'

export const PDF_LIMITS = {
  bytes: 50 * 1024 * 1024,
  pages: 300,
  markdownBytes: 2 * 1024 * 1024,
  /** Fewer words than this, or text on fewer than `minTextPages` of pages, is a scan. */
  minWords: 100,
  minTextPages: 0.3,
  budgetMs: 3 * 60_000,
  workerHeapMb: 1024,
  /** Unreferenced uploads kept per wiki; the oldest goes when another arrives. */
  staged: 3,
}

const PDF_BLOB = /^[0-9a-f]{64}\.pdf$/

export const isPdf = (bytes: Uint8Array) => Buffer.from(bytes.subarray(0, 1024)).includes('%PDF-')

/**
 * Reads an upload's body, counting bytes as they arrive: `413 too_large` past
 * `max`, whatever Content-Length said. An oversized body is drained (up to
 * twice the limit) rather than cut, so the client still gets the 413.
 */
export async function readUpload(body: AsyncIterable<Uint8Array>, max = PDF_LIMITS.bytes): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of body) {
    size += chunk.length
    if (size > max * 2) break
    if (size <= max) chunks.push(Buffer.from(chunk))
  }
  if (size > max) throw new WikiError(413, 'too_large', 'This PDF is over 50 MB.', 'file')
  if (!size) throw new WikiError(400, 'empty_upload', 'The file is empty.', 'file')
  return Buffer.concat(chunks, size)
}

export interface StagedPdf {
  original: string
  bytes: number
}

/**
 * Stores an upload (F4.2). Throws `415 not_a_pdf`, or `409 duplicate` when a
 * source already has these bytes. Keeps at most `PDF_LIMITS.staged`
 * unreferenced PDFs per wiki; the sweep deletes the rest after 24 h anyway.
 */
export async function stagePdf(wikiId: string, bytes: Uint8Array): Promise<StagedPdf> {
  if (!isPdf(bytes)) throw new WikiError(415, 'not_a_pdf', 'This file isn’t a PDF.', 'file')
  const original = blobName(bytes, 'pdf')
  const earlier = await sourceStore.findByOriginal(wikiId, original)
  if (earlier) {
    const err = duplicateError(earlier, 'file')
    err.extra = { ...err.extra, original }
    throw err
  }
  await blobStore.put(wikiId, original, bytes)

  const referenced = new Set((await readManifest(wikiId)).flatMap((e) => (e.hash ? [e.hash] : [])))
  const staged = (await blobStore.list(wikiId))
    .filter((b) => PDF_BLOB.test(b.name) && !referenced.has(b.name) && b.name !== original)
    .sort((a, b) => b.mtime.getTime() - a.mtime.getTime())
  for (const old of staged.slice(PDF_LIMITS.staged - 1)) await blobStore.delete(wikiId, old.name)
  return { original, bytes: bytes.length }
}

export interface IngestPdfInput {
  original: string
  filename: string
  instruction?: string
  allowDuplicate?: boolean
}

/** A file name fit for front matter and a commit message: no control characters, at most 200 characters. */
export function cleanFilename(name: string) {
  const s = name
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .split(/[/\\]/)
    .pop()!
    .trim()
    .slice(0, 200)
  return s || 'document.pdf'
}

/**
 * Converts a staged PDF of a wiki the caller has already checked belongs to the
 * owner. Throws `WikiError`s with the PRD's error codes.
 */
export async function ingestPdf(wikiId: string, input: IngestPdfInput, opts: IngestOptions = {}): Promise<SourceSummary> {
  const original = input.original
  if (!PDF_BLOB.test(original) || !BLOB_NAME.test(original)) {
    throw new WikiError(404, 'upload_not_found', 'That upload expired. Choose the file again.', 'file')
  }
  const filename = cleanFilename(input.filename)
  const instruction = input.instruction?.trim() || null

  const earlier = await sourceStore.findByOriginal(wikiId, original)
  if (earlier && !input.allowDuplicate) throw duplicateError(earlier, 'file')

  const session = startIngest(wikiId, PDF_LIMITS.budgetMs, () => new WikiError(504, 'timeout', 'This PDF took too long to convert.'), opts.signal)
  try {
    // Only this wiki's prefix: a hash from another wiki is not found.
    const bytes = await blobStore.get(wikiId, original)
    if (!bytes) throw new WikiError(404, 'upload_not_found', 'That upload expired. Choose the file again.', 'file')

    opts.onProgress?.({ step: 'open' })
    const raw = await readPdf(bytes, {
      maxPages: PDF_LIMITS.pages,
      timeoutMs: PDF_LIMITS.budgetMs,
      maxHeapMb: PDF_LIMITS.workerHeapMb,
      signal: session.signal,
      onPage: (done, total) => opts.onProgress?.({ step: 'pages', detail: `${done} of ${total}` }),
    })
    session.checkAborted()

    opts.onProgress?.({ step: 'build' })
    const now = opts.now ?? new Date()
    const doc = convertPdf(raw, filename, now)
    const textPages = raw.numPages - doc.pagesWithoutText.length
    if (doc.wordCount < PDF_LIMITS.minWords || textPages < raw.numPages * PDF_LIMITS.minTextPages) {
      throw new WikiError(
        422,
        'no_text_layer',
        'This PDF looks like scanned images, with no text to extract. Paste the text instead, or wait for OCR.',
        'file',
      )
    }

    const manifest = await readManifest(wikiId)
    const taken = new Set(manifest.map((e) => e.path.slice('raw/'.length, -'.md'.length)))
    const slug = sourceSlug(doc.title, null, taken)
    const id = newSourceId()
    const snapshotOf = input.allowDuplicate && earlier ? earlier.id : null

    const footer = [
      '---',
      '',
      `Converted from ${filename.replace(/([\\`*_[\]<>])/g, '\\$1')} (${raw.numPages} ${raw.numPages === 1 ? 'page' : 'pages'}) on ${now.toISOString().slice(0, 10)}.`,
      ...(doc.pagesWithoutText.length
        ? ['', `Pages with no text: ${doc.pagesWithoutText.join(', ')} (likely images or scans).`]
        : []),
    ].join('\n')
    const markdown = `${frontMatter([
      ['source_id', id],
      ['kind', 'pdf'],
      ['title', doc.title],
      ['filename', filename],
      ['author', doc.author],
      ['published', doc.published],
      ['lang', doc.lang],
      ['added_at', isoSeconds(now)],
      ['pages', raw.numPages],
      ['word_count', doc.wordCount],
      ['snapshot_of', snapshotOf],
    ])}\n# ${doc.title.replace(/\n/g, ' ').replace(/([\\`*_[\]<>])/g, '\\$1')}\n\n${doc.body}\n\n${footer}\n`
    if (Buffer.byteLength(markdown) > PDF_LIMITS.markdownBytes) {
      throw new WikiError(413, 'too_large', 'This PDF’s text is too long to add (over 2 MB).', 'file')
    }
    await opts.afterBlobs?.()
    session.checkAborted()

    opts.onProgress?.({ step: 'commit' })
    return await session.commit(
      {
        entry: {
          id,
          kind: 'pdf',
          path: `raw/${slug}.md`,
          hash: original,
          title: doc.title,
          assets: [],
          added: now.toISOString().slice(0, 10),
          ...(snapshotOf ? { snapshot_of: snapshotOf } : {}),
        },
        markdown,
        message: sourceCommitMessage(doc.title, [
          ['Source-Id', id],
          ['Kind', 'pdf'],
          ['Path', `raw/${slug}.md`],
          ['Original', original],
          ['Filename', filename],
          ['Pages', `${raw.numPages} (${doc.pagesWithoutText.length} without text)`],
          ['Snapshot-Of', snapshotOf],
        ]),
        row: {
          original,
          title: doc.title,
          site_name: doc.author ?? null,
          url: null,
          canonical_url: null,
          word_count: doc.wordCount,
          image_count: 0,
          page_count: raw.numPages,
          instruction,
          snapshot_of: snapshotOf,
        },
      },
      now,
      opts.afterCommit,
    )
  } finally {
    session.end()
  }
}
