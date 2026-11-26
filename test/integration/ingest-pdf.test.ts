// F4 acceptance criteria, driven through `stagePdf` / `ingestPdf` with temp
// WIKI_DATA_DIR and BLOB_DATA_DIR and the local Supabase Postgres. PDFs are
// built with test/helpers/make-pdf.ts. Needs `npm run db:start` and the migrations.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { deflateSync } from 'node:zlib'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { flow, makePdf, type TextRun } from '../helpers/make-pdf'
import { PDF_FIXTURES } from '../fixtures/ingest/pdf/specs'

const tmp = mkdtempSync(path.join(os.tmpdir(), 'f4-test-'))
process.env.WIKI_DATA_DIR = path.join(tmp, 'wikis')
process.env.BLOB_DATA_DIR = path.join(tmp, 'blobs')

const { getPool, closePool } = await import('../../server/utils/db')
const { wikis, wikiAt, prepareSync } = await import('../../server/lib/wiki')
const { blobStore, ensureBlobStoreReadySync, sha256 } = await import('../../server/utils/blob-store')
const { sourceStore, readManifest, servableBlob } = await import('../../server/utils/sources')
const { ingestPdf, stagePdf, PDF_LIMITS } = await import('../../server/utils/ingest/pdf')

const OWNER = 'f4testowner0'
const db = () => getPool()
let wikiId = ''

const paper = () => makePdf(PDF_FIXTURES['two-column-paper']!.spec())
const prose = (tag: string, n = 8) =>
  Array.from({ length: n }, (_, i) => `${tag} sentence ${i + 1} explains how a source becomes a page with citations by page.`).join(' ')
/** A small text PDF whose bytes differ by `tag`. */
const textPdf = (tag: string, pages = 1) =>
  makePdf({
    pages: Array.from({ length: pages }, () => flow(prose(tag), { x: 72, y: 700, width: 468 })),
    info: { Title: `Document ${tag}` },
  })

async function makeWiki(name: string) {
  const w = await wikis.create(OWNER, {
    name,
    template: 'blank',
    templateName: 'Blank',
    files: [
      { path: 'SCHEMA.md', content: '# Schema\n' },
      { path: 'index.md', content: '# Index\n' },
      { path: 'raw/sources.json', content: '[]\n' },
    ],
  })
  return w.id
}

const read = (id: string, p: string) => wikiAt(id).read(p)
/** Activity rows of a wiki: one per change (and lifecycle event). */
const changeCount = async (id: string) =>
  Number((await db().query('select count(*) from app.wiki_activity where wiki_id = $1', [id])).rows[0].count)
const rowCount = async (id: string) => Number((await db().query('select count(*) from app.source where wiki_id = $1', [id])).rows[0].count)

async function unlocked(id: string) {
  for (let i = 0; i < 400 && (await wikiAt(id).holder()); i++) await new Promise((r) => setTimeout(r, 25))
}

async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toMatchObject({ code })
}

/** Stages then converts, as the client's two requests do. */
async function addPdf(id: string, bytes: Buffer, filename = 'doc.pdf', extra: Partial<Parameters<typeof ingestPdf>[1]> = {}) {
  const { original } = await stagePdf(id, bytes)
  await unlocked(id)
  const src = await ingestPdf(id, { original, filename, ...extra })
  await unlocked(id)
  return src
}

const defaults = { ...PDF_LIMITS }

beforeAll(async () => {
  ensureBlobStoreReadySync()
  prepareSync()
  await db().query(`delete from app."user" where id = $1`, [OWNER])
  await db().query(`insert into app."user" (id, name, email, "emailVerified") values ($1, 'F4 test', 'f4-test@localhost', true)`, [OWNER])
  wikiId = await makeWiki('F4 test wiki')
})

beforeEach(async () => {
  Object.assign(PDF_LIMITS, defaults)
  await unlocked(wikiId)
})

afterAll(async () => {
  await db().query(`delete from app."user" where id = $1`, [OWNER])
  await closePool()
  rmSync(tmp, { recursive: true, force: true })
})

describe('F4 ingest from PDF upload', () => {
  it('AC1–2: one change with the markdown and one manifest line; the PDF byte for byte in the blob store', async () => {
    const bytes = paper()
    const before = await changeCount(wikiId)
    const staged = await stagePdf(wikiId, bytes)
    expect(staged).toEqual({ original: `${sha256(bytes)}.pdf`, bytes: bytes.length })
    // Staged, not yet named by any manifest: not servable.
    expect(await servableBlob(wikiId, staged.original)).toBeNull()

    const src = await ingestPdf(wikiId, { original: staged.original, filename: 'reading-pdfs.pdf', instruction: 'focus on method' })
    expect(src).toMatchObject({ kind: 'pdf', path: 'raw/reading-pdfs-into-a-wiki.md', title: 'Reading PDFs Into a Wiki', pageCount: 2, original: staged.original, siteName: 'Ada Example', imageCount: 0 })

    expect(await changeCount(wikiId)).toBe(before + 1)
    const [change] = await wikiAt(wikiId).activity({ limit: 1 })
    expect(change).toMatchObject({
      kind: 'source.added',
      title: 'Add source: Reading PDFs Into a Wiki',
      details: { sourceId: src.id, kind: 'pdf', path: 'raw/reading-pdfs-into-a-wiki.md', original: staged.original, filename: 'reading-pdfs.pdf', pages: 2, pagesWithoutText: 0, instruction: 'focus on method' },
      files: [
        { path: 'raw/reading-pdfs-into-a-wiki.md', op: 'add' },
        { path: 'raw/sources.json', op: 'update' },
      ],
    })

    const [entry] = await readManifest(wikiId)
    expect(entry).toMatchObject({ kind: 'pdf', hash: staged.original, assets: [], title: 'Reading PDFs Into a Wiki' })
    expect(entry!.url).toBeUndefined()
    expect(Buffer.compare((await blobStore.get(wikiId, staged.original))!, bytes)).toBe(0)

    const md = (await read(wikiId, src.path))!
    expect(md).toMatch(/^---\nsource_id: "[a-z0-9]{12}"\nkind: "pdf"\ntitle: "Reading PDFs Into a Wiki"\nfilename: "reading-pdfs\.pdf"\nauthor: "Ada Example"\npublished: "2026-03-12"\nlang: "en"\nadded_at: "[^"]+"\npages: 2\nword_count: \d+\nsnapshot_of: null\n---\n\n# Reading PDFs Into a Wiki\n\n\[Page 1\]\(#page-1\)\n/)
    expect(md.match(/^\[Page \d+\]\(#page-\d+\)$/gm)).toEqual(['[Page 1](#page-1)', '[Page 2](#page-2)'])
    expect(md).toContain('## 2 Method')
    expect(md).toContain('### 2.1 Data')
    expect(md).not.toContain('Fixture Journal of Tests')
    expect(md).not.toMatch(/\p{L}-\n\p{Ll}/u)
    expect(md).not.toMatch(/<[a-z/!]/i)
    expect(md.trim().endsWith('Converted from reading-pdfs.pdf (2 pages) on ' + new Date().toISOString().slice(0, 10) + '.')).toBe(true)

    // Now listed in the manifest: servable as a PDF.
    expect((await servableBlob(wikiId, staged.original))?.ext).toBe('pdf')
    const row = (await db().query('select instruction, page_count, change_id from app.source where id = $1', [src.id])).rows[0]
    expect(row).toEqual({ instruction: 'focus on method', page_count: 2, change_id: change!.id })
  })

  it('AC3: a PDF with an outline gets its headings from it', async () => {
    const src = await addPdf(wikiId, makePdf(PDF_FIXTURES['report-outline']!.spec()), 'brief_q3_final.pdf')
    // The metadata title is junk ("Microsoft Word - …"), so page 1's largest text is the title.
    expect(src.title).toBe('Quarterly Market Brief')
    const md = (await read(wikiId, src.path))!
    expect(md).toContain('## Overview of the market')
    expect(md).toContain('### Pricing')
    expect(md).toContain('## Competitors')
  })

  it('AC4: after several PDF ingests, the wiki holds only markdown under raw/; PDFs are in the blob store', async () => {
    const id = await makeWiki('F4 storage test')
    for (let i = 0; i < 6; i++) await addPdf(id, textPdf(`batch${i}`, 3), `batch-${i}.pdf`)
    const raw = (await wikiAt(id).tree()).filter((p) => p.startsWith('raw/'))
    expect(raw.filter((p) => p !== 'raw/sources.json' && !p.endsWith('.md'))).toEqual([])
    expect(raw).toHaveLength(7)
    expect((await blobStore.list(id)).filter((b) => b.name.endsWith('.pdf'))).toHaveLength(6)
  }, 60_000)

  it('AC5: the same file twice is a duplicate; "add again" makes a snapshot without a new upload', async () => {
    const bytes = textPdf('dup')
    const first = await addPdf(wikiId, bytes, 'dup.pdf')
    const err = await stagePdf(wikiId, bytes).catch((e) => e)
    expect(err).toMatchObject({ status: 409, code: 'duplicate', extra: { sourceId: first.id, path: first.path, original: `${sha256(bytes)}.pdf` } })
    await expectCode(ingestPdf(wikiId, { original: `${sha256(bytes)}.pdf`, filename: 'dup.pdf' }), 'duplicate')

    const again = await ingestPdf(wikiId, { original: `${sha256(bytes)}.pdf`, filename: 'dup.pdf', allowDuplicate: true })
    await unlocked(wikiId)
    expect(again.path).toBe(first.path.replace(/\.md$/, '-2.md'))
    expect(again.snapshotOf).toBe(first.id)
    expect((await readManifest(wikiId)).filter((e) => e.hash === `${sha256(bytes)}.pdf`)).toHaveLength(2)
  })

  it('AC6: scanned, encrypted, damaged and fake PDFs fail clearly and leave nothing behind', async () => {
    const before = await changeCount(wikiId)
    const rows = await rowCount(wikiId)
    const scanned = makePdf({ pages: [[], [], []], imagePages: [1, 2, 3] })
    const encrypted = readFileSync(path.resolve('test/fixtures/ingest/pdf/encrypted.pdf'))
    const truncated = paper().subarray(0, 600)
    for (const [bytes, code] of [
      [scanned, 'no_text_layer'],
      [encrypted, 'encrypted'],
      [truncated, 'unreadable_pdf'],
    ] as const) {
      const { original } = await stagePdf(wikiId, bytes)
      await expectCode(ingestPdf(wikiId, { original, filename: 'x.pdf' }), code)
      await unlocked(wikiId)
    }
    await expectCode(stagePdf(wikiId, Buffer.from('<!doctype html><html><body>not a pdf</body></html>')), 'not_a_pdf')
    expect(await changeCount(wikiId)).toBe(before)
    expect(await rowCount(wikiId)).toBe(rows)
  })

  it('AC7: over 300 pages is refused before the pages are read', async () => {
    const pages = Array.from({ length: 301 }, (_, i): TextRun[] => [{ text: `Page ${i + 1} text`, x: 72, y: 700 }])
    const { original } = await stagePdf(wikiId, makePdf({ pages }))
    const progress: string[] = []
    await expect(ingestPdf(wikiId, { original, filename: 'long.pdf' }, { onProgress: (p) => progress.push(p.step) })).rejects.toMatchObject({
      status: 413,
      code: 'too_many_pages',
    })
    expect(progress).not.toContain('pages')
  })

  it('AC8: a PDF built to exhaust the parser ends with 422 or 504, and the server keeps answering', async () => {
    PDF_LIMITS.workerHeapMb = 48
    PDF_LIMITS.budgetMs = 8_000
    // ~3 million tiny text runs: a small file, but a huge text layer in memory.
    const runs = 'BT /F1 1 Tf 1 0 0 1 10 10 Tm (x) Tj ET\n'.repeat(3_000_000)
    const bomb = makePdf({ pages: [[]], extraContent: { 1: runs }, compress: true })
    expect(bomb.length).toBeLessThan(2 * 1024 * 1024)
    const { original } = await stagePdf(wikiId, bomb)

    // Meanwhile the event loop must stay responsive.
    let worstLag = 0
    let last = Date.now()
    const ticker = setInterval(() => {
      const now = Date.now()
      worstLag = Math.max(worstLag, now - last - 20)
      last = now
    }, 20)
    const err = await ingestPdf(wikiId, { original, filename: 'bomb.pdf' }).catch((e) => e)
    clearInterval(ticker)
    expect(['unreadable_pdf', 'timeout']).toContain(err.code)
    expect(worstLag).toBeLessThan(200)
  }, 30_000)

  it('AC10: cancelling during conversion changes nothing; converting again needs no new upload', async () => {
    const before = await changeCount(wikiId)
    const { original } = await stagePdf(wikiId, textPdf('cancel', 20))
    const abort = new AbortController()
    await expect(
      ingestPdf(wikiId, { original, filename: 'cancel.pdf' }, { signal: abort.signal, onProgress: (p) => p.step === 'pages' && abort.abort() }),
    ).rejects.toMatchObject({ code: 'cancelled' })
    expect(await changeCount(wikiId)).toBe(before)
    await unlocked(wikiId)
    const src = await ingestPdf(wikiId, { original, filename: 'cancel.pdf' })
    expect(src.pageCount).toBe(20)
  })

  it('AC11–12: originals are scoped to their wiki', async () => {
    const other = await makeWiki('F4 other wiki')
    const src = await addPdf(other, textPdf('other'), 'other.pdf')
    // Listed in the other wiki only.
    expect(await servableBlob(wikiId, src.original!)).toBeNull()
    expect((await servableBlob(other, src.original!))?.ext).toBe('pdf')
    // Converting another wiki's upload by its hash: not found here.
    await expectCode(ingestPdf(wikiId, { original: src.original!, filename: 'x.pdf' }), 'upload_not_found')
    await expectCode(ingestPdf(wikiId, { original: '../../etc/passwd', filename: 'x.pdf' }), 'upload_not_found')
    expect(await servableBlob(wikiId, 'not-a-hash.pdf')).toBeNull()
  })

  it('keeps at most three staged uploads per wiki', async () => {
    const id = await makeWiki('F4 staging test')
    const names: string[] = []
    for (let i = 0; i < 5; i++) {
      names.push((await stagePdf(id, textPdf(`staged${i}`))).original)
      await new Promise((r) => setTimeout(r, 15)) // distinct mtimes
    }
    const left = (await blobStore.list(id)).map((b) => b.name).sort()
    expect(left).toEqual(names.slice(2).sort())
  })

  it('rebuilds a missing PDF row from the manifest and front matter (F3.16)', async () => {
    const id = await makeWiki('F4 sweep test')
    const src = await addPdf(id, textPdf('sweep', 4), 'sweep.pdf')
    await db().query('delete from app.source where id = $1', [src.id])
    const report = await sourceStore.sweep([id])
    expect(report.rowsRecreated).toBe(1)
    const again = await sourceStore.get(id, src.id)
    expect(again).toMatchObject({ kind: 'pdf', pageCount: 4, original: src.original, title: src.title })
  })
})
