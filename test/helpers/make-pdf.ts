// A minimal PDF writer for tests (F4): positioned text in Helvetica, an
// outline, metadata, and pages with no text. Enough to build fixtures for the
// layout rules without committing binary files.
import { deflateSync } from 'node:zlib'

export interface TextRun {
  text: string
  x: number
  /** Baseline, from the bottom of the page. */
  y: number
  size?: number
  bold?: boolean
}

export interface OutlineSpec {
  title: string
  page: number
  y?: number
  children?: OutlineSpec[]
}

export interface PdfSpec {
  width?: number
  height?: number
  pages: TextRun[][]
  info?: Record<string, string>
  /** The catalog's /Lang, where real PDFs keep the document language. */
  lang?: string
  outline?: OutlineSpec[]
  /** Pages drawn as a grey box with no text, like a scan. */
  imagePages?: number[]
  /** Raw extra content appended to a page's stream (for odd cases). */
  extraContent?: Record<number, string>
  /** Compress content streams. */
  compress?: boolean
}

// WinAnsiEncoding for the few non-Latin-1 characters fixtures use.
const WIN_ANSI: Record<string, string> = { '•': '\x95', '–': '\x96', '—': '\x97', '“': '\x93', '”': '\x94', '‘': '\x91', '’': '\x92', 'ﬁ': 'fi' }
const esc = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`).replace(/[•–—“”‘’ﬁ]/g, (c) => WIN_ANSI[c]!)
const str = (s: string) => `(${esc(s)})`

/** Word-wraps text into lines that fit `width`, at ~0.5 × size per character (Helvetica-ish). `word|` breaks the line after it. */
export function flow(text: string, o: { x: number; y: number; width: number; size?: number; leading?: number; indent?: number }): TextRun[] {
  const size = o.size ?? 10
  const leading = o.leading ?? size * 1.2
  const maxChars = Math.floor(o.width / (size * 0.5))
  const out: TextRun[] = []
  let line = ''
  let y = o.y
  let first = true
  const push = () => {
    const indent = first ? (o.indent ?? 0) : 0
    out.push({ text: line, x: o.x + indent, y, size })
    y -= leading
    line = ''
    first = false
  }
  for (const token of text.split(/\s+/).filter(Boolean)) {
    // A word ending in `|` forces a line break after it (to place a hyphenation).
    const word = token.replace(/\|$/, '')
    const limit = maxChars - (first ? Math.ceil((o.indent ?? 0) / (size * 0.5)) : 0)
    if (line && line.length + 1 + word.length > limit) push()
    line = line ? `${line} ${word}` : word
    if (token.endsWith('|')) push()
  }
  if (line) push()
  return out
}

/** The y below the last line `flow` returned, plus a paragraph gap. */
export const after = (runs: TextRun[], gap = 0) => (runs.at(-1)?.y ?? 0) - (runs.at(-1)?.size ?? 10) * 1.2 - gap

export function makePdf(spec: PdfSpec): Buffer {
  const W = spec.width ?? 612
  const H = spec.height ?? 792
  const objects: string[] = [] // index i holds object i+1
  const add = (body = '') => objects.push(body)
  const set = (n: number, body: string) => (objects[n - 1] = body)

  const catalog = add()
  const pagesObj = add()
  const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
  const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>')
  const pageRefs: number[] = []
  const streams: { n: number; data: Buffer; compressed: boolean }[] = []

  spec.pages.forEach((runs, i) => {
    const content: string[] = []
    if (spec.imagePages?.includes(i + 1)) content.push('0.8 g 72 72 468 648 re f')
    for (const r of runs) {
      content.push(`BT /${r.bold ? 'F2' : 'F1'} ${r.size ?? 10} Tf 1 0 0 1 ${r.x.toFixed(2)} ${r.y.toFixed(2)} Tm ${str(r.text)} Tj ET`)
    }
    if (spec.extraContent?.[i + 1]) content.push(spec.extraContent[i + 1]!)
    const raw = Buffer.from(content.join('\n'), 'latin1')
    const c = add()
    streams.push({ n: c, data: spec.compress ? deflateSync(raw) : raw, compressed: !!spec.compress })
    const p = add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${c} 0 R >>`)
    pageRefs.push(p)
  })
  set(pagesObj, `<< /Type /Pages /Kids [${pageRefs.map((p) => `${p} 0 R`).join(' ')}] /Count ${pageRefs.length} >>`)

  let outlinesRef: number | null = null
  if (spec.outline?.length) {
    outlinesRef = add()
    const build = (items: OutlineSpec[], parent: number): { first: number; last: number; count: number } => {
      const refs = items.map(() => add())
      let count = 0
      items.forEach((it, i) => {
        const kids = it.children?.length ? build(it.children, refs[i]!) : null
        count += 1 + (kids?.count ?? 0)
        const dest = `[${pageRefs[it.page - 1]} 0 R /XYZ 0 ${it.y ?? H} 0]`
        set(
          refs[i]!,
          `<< /Title ${str(it.title)} /Parent ${parent} 0 R${i ? ` /Prev ${refs[i - 1]} 0 R` : ''}${i < refs.length - 1 ? ` /Next ${refs[i + 1]} 0 R` : ''}${
            kids ? ` /First ${kids.first} 0 R /Last ${kids.last} 0 R /Count ${kids.count}` : ''
          } /Dest ${dest} >>`,
        )
      })
      return { first: refs[0]!, last: refs.at(-1)!, count }
    }
    const top = build(spec.outline, outlinesRef)
    set(outlinesRef, `<< /Type /Outlines /First ${top.first} 0 R /Last ${top.last} 0 R /Count ${top.count} >>`)
  }
  set(catalog, `<< /Type /Catalog /Pages ${pagesObj} 0 R${spec.lang ? ` /Lang ${str(spec.lang)}` : ''}${outlinesRef ? ` /Outlines ${outlinesRef} 0 R /PageMode /UseOutlines` : ''} >>`)
  const info = spec.info ? add(`<< ${Object.entries(spec.info).map(([k, v]) => `/${k} ${str(v)}`).join(' ')} >>`) : null

  const chunks: Buffer[] = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')]
  let offset = chunks[0]!.length
  const offsets: number[] = []
  objects.forEach((body, i) => {
    const n = i + 1
    offsets.push(offset)
    const s = streams.find((x) => x.n === n)
    const parts = s
      ? [
          Buffer.from(`${n} 0 obj\n<< /Length ${s.data.length}${s.compressed ? ' /Filter /FlateDecode' : ''} >>\nstream\n`, 'latin1'),
          s.data,
          Buffer.from('\nendstream\nendobj\n', 'latin1'),
        ]
      : [Buffer.from(`${n} 0 obj\n${body}\nendobj\n`, 'latin1')]
    for (const p of parts) {
      chunks.push(p)
      offset += p.length
    }
  })
  const xref = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`, ...offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)].join('')
  chunks.push(
    Buffer.from(
      `${xref}trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R${info ? ` /Info ${info} 0 R` : ''} >>\nstartxref\n${offset}\n%%EOF\n`,
      'latin1',
    ),
  )
  return Buffer.concat(chunks)
}
