// PDF text items → source markdown (F4.4–F4.7, F4.9). Pure: it takes what
// pdf-reader.ts extracted and never touches pdf.js, so it is tested on plain
// item lists and on golden files.
//
// Steps: items → fragments (runs on one baseline) → columns and reading order
// → lines → running headers and footers dropped → blocks (headings,
// paragraphs, list items, captions, footnotes, page markers) → markdown.
import { pageMarker } from '../../../shared/page-anchor'
import type { PdfInfo, PdfItem, PdfOutlineEntry, PdfPage, PdfRaw } from './pdf-reader'

// --- text cleanup -------------------------------------------------------------

const LIGATURES: Record<string, string> = { 'ﬀ': 'ff', 'ﬁ': 'fi', 'ﬂ': 'fl', 'ﬃ': 'ffi', 'ﬄ': 'ffl', 'ﬅ': 'st', 'ﬆ': 'st' }

/** Ligatures expanded, soft hyphens and control characters dropped, odd spaces made plain. */
export function cleanText(s: string) {
  return s
    .replace(/[ﬀ-ﬆ]/g, (c) => LIGATURES[c] ?? c)
    .replace(/\u00ad/g, '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\ufffd\ufeff\u200b]/g, '')
    .replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000\t]/g, ' ')
}

export const countWords = (text: string) => text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length

/** Joins two lines of one paragraph: `exam-` + `ple` → `example`, else a space. */
export function joinLines(a: string, b: string) {
  if (/\p{L}-$/u.test(a) && /^\p{Ll}/u.test(b)) return a.slice(0, -1) + b
  if (!a) return b
  return `${a} ${b}`
}

// --- geometry -------------------------------------------------------------------

interface Frag {
  s: string
  x0: number
  x1: number
  y: number
  size: number
}

export interface Line {
  text: string
  x0: number
  x1: number
  y: number
  size: number
  page: number
  /** 0: full width (or one-column page), 1: left column, 2: right column. */
  col: 0 | 1 | 2
}

/** Runs on one baseline that touch, in content order, become one fragment. */
function fragments(items: PdfItem[]): Frag[] {
  const out: Frag[] = []
  let cur: Frag | null = null
  let space = false
  for (const it of items) {
    if (it.rotated) continue
    const s = cleanText(it.s)
    const blank = !s.trim()
    if (cur) {
      const sameLine = Math.abs(it.y - cur.y) < 0.3 * Math.max(cur.size, it.size)
      const gap = it.x - cur.x1
      if (sameLine && gap > -0.5 * cur.size && gap < 0.8 * Math.max(cur.size, it.size)) {
        if (blank) {
          space = true
          cur.x1 = Math.max(cur.x1, it.x + it.w)
          continue
        }
        const needsSpace = (space || gap > 0.15 * cur.size) && !/\s$/.test(cur.s) && !/^\s/.test(s)
        cur.s += (needsSpace ? ' ' : '') + s
        cur.x1 = Math.max(cur.x1, it.x + it.w)
        if (s.trim().length > 1) cur.size = Math.max(cur.size, it.size)
        space = false
        continue
      }
    }
    space = false
    if (blank) continue
    cur = { s, x0: it.x, x1: it.x + it.w, y: it.y, size: it.size }
    out.push(cur)
  }
  for (const f of out) f.s = f.s.replace(/\s+/g, ' ').trim()
  return out.filter((f) => f.s)
}

/** The x of the gutter if the page is set in two columns, else null. */
export function findGutter(frags: Frag[], width: number): number | null {
  const chars = (f: Frag) => f.s.length
  const total = frags.reduce((n, f) => n + chars(f), 0)
  if (total < 200) return null
  let best: { g: number; score: number } | null = null
  for (let g = Math.round(width * 0.3); g <= width * 0.7; g += 2) {
    let left = 0
    let right = 0
    let cross = 0
    let nl = 0
    let nr = 0
    for (const f of frags) {
      if (f.x1 <= g) (left += chars(f)), nl++
      else if (f.x0 >= g) (right += chars(f)), nr++
      else cross += chars(f)
    }
    if (nl < 3 || nr < 3 || left < 0.15 * total || right < 0.15 * total || cross > 0.4 * total) continue
    const score = Math.min(left, right) - cross
    if (!best || score > best.score) best = { g, score }
  }
  return best?.g ?? null
}

/** Groups fragments into lines: same baseline (superscripts included), no horizontal overlap. */
function groupLines(frags: Frag[], page: number, col: Line['col']): Line[] {
  const sorted = [...frags].sort((a, b) => b.y - a.y || a.x0 - b.x0)
  const lines: { frags: Frag[]; y: number; size: number }[] = []
  for (const f of sorted) {
    const line = lines.at(-1)
    if (line && Math.abs(line.y - f.y) < 0.5 * Math.max(line.size, f.size) && !line.frags.some((g) => f.x0 < g.x1 - 1 && f.x1 > g.x0 + 1)) {
      line.frags.push(f)
      // The baseline and size of the line are its main text's, not a superscript's.
      if (f.size > line.size) (line.size = f.size), (line.y = f.y)
      continue
    }
    lines.push({ frags: [f], y: f.y, size: f.size })
  }
  return lines.map((l) => {
    const fs = l.frags.sort((a, b) => a.x0 - b.x0)
    let text = ''
    for (const f of fs) text = text ? `${text} ${f.s}` : f.s
    return { text, x0: fs[0]!.x0, x1: Math.max(...fs.map((f) => f.x1)), y: l.y, size: l.size, page, col }
  })
}

/** One page's lines in reading order: full-width blocks in place, columns left then right. */
export function pageLines(p: PdfPage, page: number): Line[] {
  const frags = fragments(p.items)
  const body = frags.filter((f) => f.y < p.height * 0.92 && f.y > p.height * 0.08)
  const gutter = findGutter(body, p.width)
  if (gutter === null) return groupLines(frags, page, 0)

  const sorted = [...frags].sort((a, b) => b.y - a.y || a.x0 - b.x0)
  const out: Line[] = []
  let left: Frag[] = []
  let right: Frag[] = []
  const flush = () => {
    out.push(...groupLines(left, page, 1), ...groupLines(right, page, 2))
    left = []
    right = []
  }
  for (const f of sorted) {
    if (f.x1 <= gutter) left.push(f)
    else if (f.x0 >= gutter) right.push(f)
    else {
      // A full-width line (title, wide figure caption) ends a band of columns.
      flush()
      out.push(...groupLines([f], page, 0))
    }
  }
  flush()
  // Merge full-width fragments that were split onto one baseline.
  return out
}

// --- whole-document statistics -----------------------------------------------------

const round = (n: number) => Math.round(n * 2) / 2

/** The size most text is set in, weighted by characters. */
function bodySize(lines: Line[]) {
  const weight = new Map<number, number>()
  for (const l of lines) weight.set(round(l.size), (weight.get(round(l.size)) ?? 0) + l.text.length)
  let best = 10
  let max = -1
  for (const [size, w] of weight) if (w > max) (max = w), (best = size)
  return best
}

const median = (xs: number[], fallback: number) => {
  if (!xs.length) return fallback
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]!
}

const PAGE_NUMBER = /^(?:[-–—]\s*)?(?:page\s*)?(?:\d{1,4}|[ivxlc]{1,7})(?:\s*(?:of|\/)\s*\d{1,4})?(?:\s*[-–—])?$/i
const zoneKey = (t: string) => t.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim()

/** Running headers and footers: top or bottom 8% of the page, repeated on half the pages. Page numbers too. */
function dropRunningLines(pages: Line[][], heights: number[]) {
  const zone = (l: Line) => (l.y > heights[l.page - 1]! * 0.92 ? 'top' : l.y < heights[l.page - 1]! * 0.08 ? 'bottom' : null)
  const seen = new Map<string, Set<number>>()
  for (const lines of pages) {
    for (const l of lines) {
      const z = zone(l)
      if (!z) continue
      const key = `${z}:${zoneKey(l.text)}`
      if (!seen.has(key)) seen.set(key, new Set())
      seen.get(key)!.add(l.page)
    }
  }
  const withText = pages.filter((p) => p.length).length
  const threshold = Math.max(2, Math.ceil(withText / 2))
  return pages.map((lines) =>
    lines.filter((l) => {
      const z = zone(l)
      if (!z) return true
      if (PAGE_NUMBER.test(l.text.trim())) return false
      return (seen.get(`${z}:${zoneKey(l.text)}`)?.size ?? 0) < threshold
    }),
  )
}

// --- metadata --------------------------------------------------------------------

const JUNK_TITLE = [/\.(docx?|pdf|pptx?|xlsx?|odt|rtf|tex|dvi|indd|txt|qxd|ps)$/i, /^microsoft (word|powerpoint|excel)\b/i, /^untitled\b/i, /^[\d\s_.-]+$/, /^(title|document|slide \d+)$/i]

export function usableMetaTitle(t: string | undefined) {
  const s = t?.replace(/\s+/g, ' ').trim()
  if (!s || s.length < 4 || JUNK_TITLE.some((re) => re.test(s))) return null
  return s
}

export function titleFromFilename(filename: string) {
  return filename
    .replace(/\.pdf$/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** `D:20170612...` → `2017-06-12`, if plausible (1993 or later, not in the future). */
export function pdfDate(d: string | undefined, now = new Date()) {
  const m = /^(?:D:)?(\d{4})(\d{2})?(\d{2})?/.exec(d ?? '')
  if (!m) return undefined
  const [y, mo = '01', da = '01'] = [m[1]!, m[2], m[3]]
  const date = new Date(`${y}-${mo}-${da}T00:00:00Z`)
  if (Number.isNaN(date.getTime()) || Number(y) < 1993 || date > now) return undefined
  return date.toISOString().slice(0, 10)
}

const normTitle = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '')

// --- blocks ----------------------------------------------------------------------------

export type Block =
  | { type: 'page'; n: number }
  | { type: 'heading'; level: number; text: string; size?: number; y?: number; page?: number }
  | { type: 'para'; text: string; caption?: boolean }
  | { type: 'item'; marker: string; text: string }
  | { type: 'footnote'; text: string }

const BULLET = /^([•◦▪‣∙●○■□►▸➢✓–—-])\s+/
const ORDERED = /^(\d{1,3}[.)]|\(\d{1,3}\)|\([a-z]\)|[a-z]\)|\([ivx]{1,5}\)|[ivx]{1,5}\.)\s+(?=\S)/
const NUMBERED_HEADING = /^(\d{1,2}(?:\.\d{1,2}){0,4})\.?\s+(?=\p{L})/u
const CAPTION = /^(fig\.?|figure|table|exhibit|chart)\s*\d+[a-z]?\s*[.:|—–-]/i
const FOOTNOTE_START = /^(\d{1,3}|[*†‡§¶])\s*\S/
const TERMINAL = /[.!?:;]["”’)\]]?$/

export interface ConvertedPdf {
  title: string
  author?: string
  published?: string
  lang?: string
  body: string
  wordCount: number
  /** 1-based pages with no text at all (images or scans). */
  pagesWithoutText: number[]
}

interface Stats {
  body: number
  lineGap: number
  colLeft: Map<string, number>
  colRight: Map<string, number>
}

const colKey = (l: Line) => `${l.page}:${l.col}`

function stats(all: Line[]): Stats {
  const body = bodySize(all)
  const gaps: number[] = []
  for (let i = 1; i < all.length; i++) {
    const a = all[i - 1]!
    const b = all[i]!
    if (a.page !== b.page || a.col !== b.col || round(a.size) !== body || round(b.size) !== body) continue
    const g = a.y - b.y
    if (g > 0.8 * body && g < 2.5 * body) gaps.push(g)
  }
  const colLeft = new Map<string, number>()
  const colRight = new Map<string, number>()
  for (const l of all) {
    if (round(l.size) !== body) continue
    const k = colKey(l)
    colLeft.set(k, Math.min(colLeft.get(k) ?? Infinity, l.x0))
    colRight.set(k, Math.max(colRight.get(k) ?? -Infinity, l.x1))
  }
  return { body, lineGap: median(gaps, body * 1.2), colLeft, colRight }
}

/** Heading level for each line index: from the outline when the PDF has one, else guessed. */
function headingLevels(all: Line[], st: Stats, outline: PdfOutlineEntry[], skip: Set<Line>) {
  const levels = new Map<Line, number>()
  const synthetic: { before: Line | null; page: number; level: number; text: string }[] = []
  const usable = outline.filter((o) => o.page)
  if (usable.length >= 2) {
    for (const o of usable) {
      const level = Math.min(6, o.depth + 2)
      const want = normTitle(o.title)
      const onPage = all.filter((l) => l.page === o.page && !skip.has(l))
      const below = o.y === undefined ? onPage : onPage.filter((l) => l.y <= o.y! + l.size)
      let matched = false
      for (const pool of [below, onPage]) {
        for (let i = 0; i < pool.length && !matched; i++) {
          const first = normTitle(pool[i]!.text)
          if (!first || levels.has(pool[i]!)) continue
          if (first === want || (first.length >= 4 && want.startsWith(first)) || (want.length >= 6 && first.startsWith(want) && first.length < want.length * 1.6)) {
            // A heading that wraps: take following lines while they complete the title.
            let got = first
            levels.set(pool[i]!, level)
            for (let j = i + 1; j < pool.length && got.length < want.length; j++) {
              const next = normTitle(pool[j]!.text)
              if (!want.startsWith(got + next)) break
              got += next
              levels.set(pool[j]!, -1) // continuation of the heading above
            }
            matched = true
          }
        }
        if (matched) break
      }
      // No matching line: insert the heading where the outline points, or at the end of the page.
      if (!matched) synthetic.push({ before: o.y === undefined ? null : (below[0] ?? null), page: o.page!, level, text: o.title })
    }
    return { levels, synthetic }
  }

  // No outline: larger sizes are headings, ranked largest first.
  const isCandidate = (l: Line) =>
    !skip.has(l) && l.size >= st.body * 1.15 && countWords(l.text) <= 15 && /\p{L}/u.test(l.text) && !/[,;]$/.test(l.text)
  const sizes = [...new Set(all.filter(isCandidate).map((l) => round(l.size)))].sort((a, b) => b - a)
  for (let i = 0; i < all.length; i++) {
    const l = all[i]!
    if (skip.has(l)) continue
    const numbered = NUMBERED_HEADING.exec(l.text)
    const depth = numbered ? numbered[1]!.split('.').length : 0
    if (isCandidate(l) && !/[.]$/.test(l.text.replace(/\.\.\.$/, ''))) {
      const prev = all[i - 1]
      // A second line of the same heading (same size, right below).
      if (prev && levels.has(prev) && round(prev.size) === round(l.size) && prev.page === l.page && prev.y - l.y < l.size * 1.8 && !numbered) {
        levels.set(l, -1)
        continue
      }
      levels.set(l, depth ? Math.min(6, depth + 1) : Math.min(4, 2 + sizes.indexOf(round(l.size))))
      continue
    }
    // Body-size numbered headings: "3.2 Scaled attention" on a line of its own.
    if (numbered && round(l.size) >= st.body && countWords(l.text) <= 10 && !TERMINAL.test(l.text) && /^\S+\s+\p{Lu}/u.test(l.text)) {
      const prev = all[i - 1]
      const next = all[i + 1]
      const gapBefore = prev && prev.page === l.page && prev.col === l.col ? prev.y - l.y : Infinity
      const gapAfter = next && next.page === l.page && next.col === l.col ? l.y - next.y : Infinity
      const multi = depth >= 2
      if ((multi && gapBefore > st.lineGap * 1.15) || (gapBefore > st.lineGap * 1.4 && gapAfter > st.lineGap * 1.2)) {
        levels.set(l, Math.min(6, depth + 1))
      }
    }
  }
  return { levels, synthetic }
}

/** Builds the document's blocks, page by page. */
export function buildBlocks(raw: PdfRaw, filename: string): { blocks: Block[]; title: string; pagesWithoutText: number[] } {
  const perPage = dropRunningLines(
    raw.pages.map((p, i) => pageLines(p, i + 1)),
    raw.pages.map((p) => p.height),
  )
  const pagesWithoutText = raw.pages.flatMap((p, i) => (p.items.some((it) => it.s.trim()) ? [] : [i + 1]))
  const all = perPage.flat()
  const st = stats(all)

  // Title: metadata, else the largest text near the top of page 1, else the file name.
  const skip = new Set<Line>()
  const page1 = perPage[0] ?? []
  const top = page1.filter((l) => l.y > (raw.pages[0]?.height ?? 0) * 0.45)
  const maxSize = Math.max(0, ...top.map((l) => l.size))
  const titleLines: Line[] = []
  if (maxSize >= st.body * 1.15) {
    const i = page1.findIndex((l) => l.size === maxSize && top.includes(l))
    titleLines.push(page1[i]!)
    for (let j = i + 1; j < i + 3 && j < page1.length; j++) {
      const l = page1[j]!
      if (l.size !== maxSize || titleLines.at(-1)!.y - l.y > maxSize * 1.8) break
      titleLines.push(l)
    }
  }
  const fromLines = titleLines.reduce((t, l) => joinLines(t, l.text), '').trim()
  const meta = usableMetaTitle(raw.info.title)
  const title = meta ?? (fromLines && countWords(fromLines) <= 30 ? fromLines : null) ?? (titleFromFilename(filename) || 'Untitled PDF')
  if (titleLines.length && (!meta || normTitle(meta) === normTitle(fromLines) || normTitle(fromLines).startsWith(normTitle(meta)))) {
    for (const l of titleLines) skip.add(l)
  }

  const { levels, synthetic } = headingLevels(all, st, raw.outline, skip)

  const blocks: Block[] = []
  let open: { block: Extract<Block, { type: 'para' | 'item' }>; index: number; first: Line; last: Line } | null = null
  let pendingFootnotes: string[] = []
  let footnotes: Block[] = []

  const flushFootnotes = () => {
    for (const t of pendingFootnotes) blocks.push({ type: 'footnote', text: t })
    pendingFootnotes = []
  }
  const close = () => {
    open = null
    flushFootnotes()
  }
  const lastHeading = () => {
    const b = blocks.at(-1)
    return b?.type === 'heading' ? b : null
  }

  const startsNew = (prev: Line, cur: Line, item: boolean, first: Line) => {
    const sameFlow = prev.page === cur.page && prev.col === cur.col && prev.y > cur.y
    if (Math.abs(cur.size - prev.size) > 0.08 * Math.max(cur.size, prev.size)) return true
    if (!sameFlow) {
      // Next column or next page: carry on unless the sentence ended there.
      if (TERMINAL.test(prev.text)) return true
      return item ? false : cur.x0 > (st.colLeft.get(colKey(cur)) ?? cur.x0) + 0.8 * st.body
    }
    const gap = prev.y - cur.y
    if (gap > st.lineGap * 1.4) return true
    if (item) return cur.x0 <= first.x0 + 0.3 * st.body
    const left = st.colLeft.get(colKey(cur)) ?? cur.x0
    const right = st.colRight.get(colKey(prev)) ?? prev.x1
    // A first-line indent starts a paragraph.
    if (cur.x0 > prev.x0 + 0.8 * st.body && cur.x0 > left + 0.8 * st.body) return true
    // A short line that ends a sentence ended its paragraph.
    if (TERMINAL.test(prev.text) && prev.x1 < left + (right - left) * 0.8) return true
    return false
  }

  for (let p = 0; p < perPage.length; p++) {
    const n = p + 1
    const lines = perPage[p]!
    const height = raw.pages[p]!.height
    let markerPending = true
    footnotes = []

    const placeMarker = (continues: boolean) => {
      if (!markerPending) return
      markerPending = false
      if (continues && open) {
        blocks.splice(open.index, 0, { type: 'page', n })
        open.index++
      } else {
        close()
        blocks.push({ type: 'page', n })
      }
    }

    for (const l of lines) {
      if (skip.has(l)) continue
      for (const s of synthetic.filter((s) => s.before === l)) {
        placeMarker(false)
        close()
        blocks.push({ type: 'heading', level: s.level, text: s.text })
      }

      const level = levels.get(l)
      if (level !== undefined) {
        placeMarker(false)
        const h = lastHeading()
        if (level === -1 && h) {
          h.text = joinLines(h.text, l.text)
          continue
        }
        close()
        blocks.push({ type: 'heading', level: Math.max(2, level), text: l.text, size: l.size, y: l.y, page: n })
        continue
      }

      // Footnotes: small text at the bottom of the page.
      const small = l.size < st.body * 0.92
      if (small && l.y < height * 0.25 && (FOOTNOTE_START.test(l.text) || footnotes.length)) {
        const lastNote = footnotes.at(-1)
        if (lastNote && lastNote.type === 'footnote' && !FOOTNOTE_START.test(l.text)) lastNote.text = joinLines(lastNote.text, l.text)
        else footnotes.push({ type: 'footnote', text: l.text })
        continue
      }

      const bullet = BULLET.exec(l.text)
      const ordered = bullet ? null : ORDERED.exec(l.text)
      if (bullet || ordered) {
        placeMarker(false)
        close()
        const marker = bullet ? '-' : ordered![1]!
        const text = l.text.slice((bullet ?? ordered)![0].length)
        const block = { type: 'item' as const, marker, text }
        blocks.push(block)
        open = { block, index: blocks.length - 1, first: l, last: l }
        continue
      }

      if (open && !CAPTION.test(l.text) && !startsNew(open.last, l, open.block.type === 'item', open.first)) {
        placeMarker(true)
        open.block.text = joinLines(open.block.text, l.text)
        open.last = l
        continue
      }

      placeMarker(false)
      close()
      const block = { type: 'para' as const, text: l.text, ...(CAPTION.test(l.text) ? { caption: true } : {}) }
      blocks.push(block)
      open = { block, index: blocks.length - 1, first: l, last: l }
    }
    for (const s of synthetic.filter((s) => s.page === n && s.before === null)) {
      placeMarker(false)
      close()
      blocks.push({ type: 'heading', level: s.level, text: s.text })
    }
    placeMarker(false)
    // This page's footnotes go after its text, or after the paragraph that runs on.
    pendingFootnotes.push(...footnotes.map((f) => (f as { text: string }).text))
    if (!open) flushFootnotes()
  }
  close()
  return { blocks, title, pagesWithoutText }
}

// --- markdown --------------------------------------------------------------------------

/** Escapes what markdown would read as syntax, and anything that looks like HTML. */
export function escapeInline(s: string) {
  return s.replace(/([\\`*_[\]<>~])/g, '\\$1').replace(/&(?=#?\w+;)/g, '\\&')
}

function escapeBlock(s: string) {
  const t = escapeInline(s)
  return t
    .replace(/^(#{1,6})(?=\s|$)/, '\\$1')
    .replace(/^([+-])(?=\s)/, '\\$1')
    .replace(/^(\d{1,9})([.)])(?=\s)/, '$1\\$2')
    .replace(/^([=-]{2,}\s*)$/, '\\$1')
}

export function blocksToMarkdown(blocks: Block[]) {
  const out: string[] = []
  let prev: Block | null = null
  for (const b of blocks) {
    let text: string
    switch (b.type) {
      case 'page':
        text = pageMarker(b.n)
        break
      case 'heading':
        text = `${'#'.repeat(b.level)} ${escapeInline(b.text)}`
        break
      case 'para':
        text = b.caption ? `*${escapeInline(b.text)}*` : escapeBlock(b.text)
        break
      case 'footnote':
        text = escapeBlock(b.text)
        break
      case 'item': {
        const m = /^(\d{1,3})[.)]$/.exec(b.marker)
        text = m ? `${m[1]}. ${escapeInline(b.text)}` : b.marker === '-' ? `- ${escapeInline(b.text)}` : `- ${escapeInline(`${b.marker} ${b.text}`)}`
        break
      }
    }
    // Items of one list sit together; everything else is separated by a blank line.
    out.push(prev?.type === 'item' && b.type === 'item' ? '\n' : out.length ? '\n\n' : '', text)
    prev = b
  }
  return out.join('')
}

export function pdfLang(info: PdfInfo) {
  const m = /^([a-z]{2,3})(?:[-_]|$)/i.exec(info.lang ?? '')
  return m ? m[1]!.toLowerCase() : undefined
}

/** The whole conversion: blocks, markdown body, title and metadata. */
export function convertPdf(raw: PdfRaw, filename: string, now = new Date()): ConvertedPdf {
  const { blocks, title, pagesWithoutText } = buildBlocks(raw, filename)
  const body = blocksToMarkdown(blocks)
  const text = blocks.flatMap((b) => ('text' in b ? [b.text] : [])).join(' ')
  return {
    title,
    author: raw.info.author?.replace(/\s+/g, ' ').trim() || undefined,
    published: pdfDate(raw.info.creationDate, now),
    lang: pdfLang(raw.info),
    body,
    wordCount: countWords(text),
    pagesWithoutText,
  }
}
