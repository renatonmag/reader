// F4: PDF conversion. Layout rules on plain item lists, metadata helpers,
// and golden files for PDFs built with test/helpers/make-pdf.ts.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { markerPage, PAGE_MARKER_LINE, pageAnchor, pageMarker } from '../../shared/page-anchor'
import {
  blocksToMarkdown,
  buildBlocks,
  cleanText,
  convertPdf,
  escapeInline,
  joinLines,
  pdfDate,
  pdfLang,
  titleFromFilename,
  usableMetaTitle,
} from '../../server/utils/ingest/pdf-convert'
import { isPdf, readUpload } from '../../server/utils/ingest/pdf'
import { readPdf, type PdfItem, type PdfRaw } from '../../server/utils/ingest/pdf-reader'
import { after, flow, makePdf, type TextRun } from '../helpers/make-pdf'
import { PDF_FIXTURES } from '../fixtures/ingest/pdf/specs'

/** Text runs → what the worker would send, without pdf.js. */
const items = (runs: TextRun[]): PdfItem[] => runs.map((r) => ({ s: r.text, x: r.x, y: r.y, size: r.size ?? 10, w: r.text.length * (r.size ?? 10) * 0.5 }))
const raw = (pages: TextRun[][], extra: Partial<PdfRaw> = {}): PdfRaw => ({
  numPages: pages.length,
  info: {},
  outline: [],
  pages: pages.map((p) => ({ width: 612, height: 792, items: items(p) })),
  ...extra,
})
const md = (r: PdfRaw, filename = 'doc.pdf') => blocksToMarkdown(buildBlocks(r, filename).blocks)

const prose = (n: number) =>
  Array.from({ length: n }, (_, i) => `Sentence ${i + 1} of the body text says something about sources and wikis.`).join(' ')

describe('page markers', () => {
  it('writes, matches and reads back the same anchor', () => {
    expect(pageMarker(12)).toBe('[Page 12](#page-12)')
    expect(pageAnchor(12)).toBe('page-12')
    expect(PAGE_MARKER_LINE.exec(pageMarker(7))?.[1]).toBe('7')
    expect(PAGE_MARKER_LINE.test('[Page 7](#page-8)')).toBe(false)
    expect(markerPage('Page 12', '#page-12')).toBe(12)
    expect(markerPage('Page 12', '#page-13')).toBeNull()
    expect(markerPage('See page 12', '#page-12')).toBeNull()
  })
})

describe('text helpers', () => {
  it('expands ligatures and drops soft hyphens and control characters', () => {
    expect(cleanText('ﬁnd the ﬂow, e­x\u0007ample here')).toBe('find the flow, example here')
  })
  it('joins hyphenated line ends only before a lowercase letter', () => {
    expect(joinLines('the conver-', 'sion keeps')).toBe('the conversion keeps')
    expect(joinLines('see Smith-', 'Jones')).toBe('see Smith- Jones')
    expect(joinLines('one', 'two')).toBe('one two')
  })
  it('escapes markdown syntax and HTML', () => {
    expect(escapeInline('a *b* _c_ [d](e) <script> &amp; `x` ~~y~~')).toBe(
      'a \\*b\\* \\_c\\_ \\[d\\](e) \\<script\\> \\&amp; \\`x\\` \\~\\~y\\~\\~',
    )
  })
})

describe('metadata', () => {
  it('rejects junk metadata titles', () => {
    expect(usableMetaTitle('Microsoft Word - final_v2.docx')).toBeNull()
    expect(usableMetaTitle('untitled')).toBeNull()
    expect(usableMetaTitle('paper.pdf')).toBeNull()
    expect(usableMetaTitle('abc')).toBeNull()
    expect(usableMetaTitle('  Attention Is All You Need ')).toBe('Attention Is All You Need')
  })
  it('makes a title from a file name', () => {
    expect(titleFromFilename('brief_q3-final.PDF')).toBe('brief q3 final')
  })
  it('parses plausible PDF dates only', () => {
    const now = new Date('2026-11-26T00:00:00Z')
    expect(pdfDate('D:20170612090000Z', now)).toBe('2017-06-12')
    expect(pdfDate('D:2017', now)).toBe('2017-01-01')
    expect(pdfDate('D:19800101', now)).toBeUndefined()
    expect(pdfDate('D:20300101', now)).toBeUndefined()
    expect(pdfDate('garbage', now)).toBeUndefined()
  })
  it('keeps the primary language subtag', () => {
    expect(pdfLang({ lang: 'en-US' })).toBe('en')
    expect(pdfLang({ lang: 'pt_BR' })).toBe('pt')
    expect(pdfLang({})).toBeUndefined()
  })
})

describe('layout', () => {
  it('drops running headers, footers and page numbers but keeps a marker per page', () => {
    const pages = [1, 2, 3].map((n) => [
      { text: 'Fixture Report — Draft', x: 72, y: 760, size: 8 },
      ...flow(prose(4), { x: 72, y: 700, width: 468 }),
      { text: `Page ${n} of 3`, x: 280, y: 30, size: 8 },
    ])
    const out = md(raw(pages))
    expect(out).not.toMatch(/Fixture Report|Page \d of 3/)
    expect(out.match(/^\[Page \d\]\(#page-\d\)$/gm)).toEqual(['[Page 1](#page-1)', '[Page 2](#page-2)', '[Page 3](#page-3)'])
  })

  it('reads the left column before the right one', () => {
    const left = flow(`LEFT ${prose(6)}`, { x: 54, y: 700, width: 243 })
    const right = flow(`RIGHT ${prose(6)}`, { x: 315, y: 700, width: 243 })
    const out = md(raw([[...left, ...right].sort((a, b) => b.y - a.y)]))
    expect(out.indexOf('RIGHT')).toBeGreaterThan(out.indexOf('LEFT'))
    // Each column is one paragraph, read in order (not interleaved line by line).
    expect(out).toContain('Sentence 6 of the body text says something about sources and wikis.\n\nRIGHT Sentence 1')
  })

  it('starts paragraphs at a gap or an indent, and joins wrapped lines', () => {
    const a = flow(prose(3), { x: 72, y: 700, width: 468 })
    const b = flow(prose(3), { x: 72, y: after(a, 8), width: 468 })
    const c = flow(prose(3), { x: 72, y: after(b), width: 468, indent: 18 })
    const out = md(raw([[...a, ...b, ...c]]))
    expect(out.split('\n\n').filter((p) => p.startsWith('Sentence 1'))).toHaveLength(3)
  })

  it('makes headings from larger text and numbering depth', () => {
    const runs: TextRun[] = [
      { text: '1 Introduction', x: 72, y: 700, size: 14 },
      ...flow(prose(3), { x: 72, y: 680, width: 468 }),
      { text: '1.1 Background', x: 72, y: 610, size: 12 },
      ...flow(prose(3), { x: 72, y: 592, width: 468 }),
      { text: 'Closing remarks', x: 72, y: 520, size: 14 },
      ...flow(prose(2), { x: 72, y: 500, width: 468 }),
    ]
    const out = md(raw([runs], { info: { title: 'Some Report Title' } }))
    expect(out).toContain('## 1 Introduction')
    expect(out).toContain('### 1.1 Background')
    expect(out).toContain('## Closing remarks')
  })

  it('takes the title from page 1 when the metadata has none, and leaves it out of the body', () => {
    const r = raw([[{ text: 'A Real Title', x: 72, y: 720, size: 22 }, ...flow(prose(4), { x: 72, y: 680, width: 468 })]])
    const { title, blocks } = buildBlocks(r, 'scan_0001.pdf')
    expect(title).toBe('A Real Title')
    expect(blocksToMarkdown(blocks)).not.toContain('A Real Title')
    expect(buildBlocks(raw([flow(prose(4), { x: 72, y: 680, width: 468 })]), 'my_notes-v2.pdf').title).toBe('my notes v2')
  })

  it('turns bullets and numbers into list items, with continuation lines joined', () => {
    const runs: TextRun[] = [
      ...flow(prose(2), { x: 72, y: 700, width: 468 }),
      { text: '• First point', x: 80, y: 650 },
      { text: '• Second point that', x: 80, y: 638 },
      { text: 'wraps onto a second line', x: 92, y: 626 },
      { text: '2) Numbered', x: 80, y: 614 },
    ]
    expect(md(raw([runs]))).toContain('- First point\n- Second point that wraps onto a second line\n2. Numbered')
  })

  it('keeps a paragraph whole across a page break, with the marker before it', () => {
    const p1 = flow(`${prose(3)} and it carries`, { x: 72, y: 700, width: 468 })
    const p2 = flow('on here on the second page.', { x: 72, y: 700, width: 468 })
    const out = md(raw([p1, p2]))
    expect(out).toMatch(/\[Page 2\]\(#page-2\)\n\nSentence 1[^\n]*and it carries on here on the second page\./)
  })

  it('escapes text that would read as markdown', () => {
    const out = md(raw([flow('# not a heading <b>bold</b> *x* and more words to make a line', { x: 72, y: 700, width: 468 })]))
    expect(out).toContain('\\# not a heading \\<b\\>bold\\</b\\> \\*x\\*')
  })

  it('uses outline entries as headings at their depth, and inserts unmatched ones', () => {
    const runs: TextRun[] = [
      { text: 'Overview', x: 72, y: 700, size: 10 },
      ...flow(prose(3), { x: 72, y: 686, width: 468 }),
      { text: 'Details', x: 72, y: 620, size: 10 },
      ...flow(prose(3), { x: 72, y: 606, width: 468 }),
    ]
    const out = md(
      raw([runs], {
        outline: [
          { title: 'Overview', depth: 0, page: 1, y: 712 },
          { title: 'Details', depth: 1, page: 1, y: 632 },
          { title: 'Missing section', depth: 0, page: 1 },
        ],
      }),
    )
    expect(out).toContain('## Overview')
    expect(out).toContain('### Details')
    expect(out.trim().endsWith('## Missing section')).toBe(true)
  })

  it('counts pages with no text', () => {
    const r = raw([flow(prose(10), { x: 72, y: 700, width: 468 }), []])
    expect(convertPdf(r, 'x.pdf').pagesWithoutText).toEqual([2])
  })
})

describe('upload helpers', () => {
  it('sniffs PDFs by their bytes', () => {
    expect(isPdf(Buffer.from('%PDF-1.7\n...'))).toBe(true)
    expect(isPdf(Buffer.from('\n\n%PDF-1.4'))).toBe(true)
    expect(isPdf(Buffer.from('<!doctype html><title>x</title>'))).toBe(false)
  })
  it('counts the body against the cap', async () => {
    async function* chunks(n: number, size: number) {
      for (let i = 0; i < n; i++) yield Buffer.alloc(size, 1)
    }
    expect((await readUpload(chunks(3, 10), 30)).length).toBe(30)
    await expect(readUpload(chunks(4, 10), 30)).rejects.toMatchObject({ code: 'too_large', status: 413 })
    await expect(readUpload(chunks(0, 10), 30)).rejects.toMatchObject({ code: 'empty_upload' })
  })
})

describe('golden files (make-pdf → pdf.js → markdown)', () => {
  const dir = path.resolve('test/fixtures/ingest/pdf')
  for (const [name, f] of Object.entries(PDF_FIXTURES)) {
    it(name, async () => {
      const r = await readPdf(makePdf(f.spec()), { maxPages: 300, timeoutMs: 30_000, maxHeapMb: 256 })
      const doc = convertPdf(r, f.filename, new Date('2026-11-26T00:00:00Z'))
      const got = `<!-- title: ${doc.title} | author: ${doc.author ?? ''} | published: ${doc.published ?? ''} | words: ${doc.wordCount} -->\n\n${doc.body}\n`
      const file = path.join(dir, `${name}.md`)
      if (process.env.UPDATE_GOLDEN || !existsSync(file)) writeFileSync(file, got)
      expect(got).toBe(readFileSync(file, 'utf8'))
      expect(doc.body).not.toMatch(/<[a-z/!]/i)
    })
  }
})
