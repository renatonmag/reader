// Reads a PDF's text in a worker thread (F4.3). pdf.js runs there, not in
// Nitro's thread, so a big or hostile PDF can't block other requests or use up
// the server's memory: the worker's heap is capped and a deadline (or the
// client going away) terminates it.
//
// The worker only extracts: per page, the text items with their position and
// size, plus metadata and the outline. Layout (columns, paragraphs, headings)
// is a pure function in pdf-convert.ts, so it can be tested without pdf.js.
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import { WikiError } from '../../lib/wiki'

/** One text run: string, baseline origin (PDF units, y up), font size, advance width. */
export interface PdfItem {
  s: string
  x: number
  y: number
  size: number
  w: number
  /** True when the run is rotated off the horizontal (side labels, watermarks). */
  rotated?: boolean
}

export interface PdfPage {
  width: number
  height: number
  items: PdfItem[]
}

export interface PdfOutlineEntry {
  title: string
  depth: number
  /** 1-based page, if the destination resolved. */
  page?: number
  /** Target y on the page (PDF units), if the destination gives one. */
  y?: number
}

export interface PdfInfo {
  title?: string
  author?: string
  creationDate?: string
  lang?: string
}

export interface PdfRaw {
  numPages: number
  info: PdfInfo
  outline: PdfOutlineEntry[]
  pages: PdfPage[]
}

export interface ReadPdfOptions {
  maxPages: number
  timeoutMs: number
  maxHeapMb: number
  signal?: AbortSignal
  /** Called once the page count is known, then after each page. */
  onPage?: (done: number, total: number) => void
}

/** Where pdf.js lives, so the worker can import it and read its CMaps and fonts from disk. */
function pdfjsPaths() {
  const tryResolve = (from: string) => {
    try {
      return createRequire(from).resolve('pdfjs-dist/legacy/build/pdf.mjs')
    } catch {
      return null
    }
  }
  const lib = tryResolve(import.meta.url) ?? tryResolve(path.join(process.cwd(), 'package.json'))
  if (!lib) throw new Error('[pdf] pdfjs-dist is not installed')
  const root = path.resolve(path.dirname(lib), '../..')
  return {
    lib: pathToFileURL(lib).href,
    cMapUrl: `${path.join(root, 'cmaps')}${path.sep}`,
    standardFontDataUrl: `${path.join(root, 'standard_fonts')}${path.sep}`,
  }
}

// Plain JS, run with `eval: true`, so it needs no bundling and no file next to
// the server build. It talks to the parent only through messages.
const WORKER_SOURCE = String.raw`
const { parentPort, workerData } = require('node:worker_threads')
const post = (m) => parentPort.postMessage(m)
;(async () => {
  const pdfjs = await import(workerData.lib)
  const task = pdfjs.getDocument({
    data: workerData.bytes,
    enableXfa: false,
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: false,
    verbosity: 0,
    cMapUrl: workerData.cMapUrl,
    cMapPacked: true,
    standardFontDataUrl: workerData.standardFontDataUrl,
  })
  task.onPassword = () => { post({ type: 'error', code: 'encrypted' }); process.exit(0) }
  let doc
  try {
    doc = await task.promise
  } catch (e) {
    post({ type: 'error', code: e && e.name === 'PasswordException' ? 'encrypted' : 'unreadable', message: String(e && e.message) })
    return
  }
  const numPages = doc.numPages
  let info = {}
  try {
    const m = await doc.getMetadata()
    const i = m.info || {}
    const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
    info = { title: str(i.Title), author: str(i.Author), creationDate: str(i.CreationDate), lang: str(i.Language) }
  } catch {}
  post({ type: 'open', numPages, info })
  if (numPages > workerData.maxPages) return

  const outline = []
  try {
    const walk = async (items, depth) => {
      for (const o of items || []) {
        if (outline.length >= 2000) return
        const entry = { title: String(o.title || '').replace(/\s+/g, ' ').trim(), depth }
        try {
          let dest = o.dest
          if (typeof dest === 'string') dest = await doc.getDestination(dest)
          if (Array.isArray(dest) && dest[0]) {
            const ref = dest[0]
            const index = typeof ref === 'number' ? ref : await doc.getPageIndex(ref)
            entry.page = index + 1
            if (dest[1] && dest[1].name === 'XYZ' && typeof dest[3] === 'number') entry.y = dest[3]
            else if (dest[1] && (dest[1].name === 'FitH' || dest[1].name === 'FitBH') && typeof dest[2] === 'number') entry.y = dest[2]
          }
        } catch {}
        if (entry.title) outline.push(entry)
        await walk(o.items, depth + 1)
      }
    }
    await walk(await doc.getOutline(), 0)
  } catch {}
  post({ type: 'outline', outline })

  for (let n = 1; n <= numPages; n++) {
    const out = { type: 'page', n, width: 0, height: 0, items: [] }
    try {
      const page = await doc.getPage(n)
      const [x0, y0, x1, y1] = page.view
      out.width = x1 - x0
      out.height = y1 - y0
      const content = await page.getTextContent()
      for (const it of content.items) {
        if (typeof it.str !== 'string' || !it.str) continue
        const [a, b, c, d, e, f] = it.transform
        const size = Math.hypot(c, d) || Math.hypot(a, b)
        if (!size) continue
        out.items.push({
          s: it.str,
          x: e - x0,
          y: f - y0,
          size,
          w: it.width,
          ...(Math.abs(b) > 0.01 * size || Math.abs(c) > 0.01 * size || a < 0 ? { rotated: true } : {}),
        })
      }
      page.cleanup()
    } catch {
      out.broken = true
    }
    post(out)
  }
  post({ type: 'done' })
  await doc.destroy()
})().catch((e) => post({ type: 'error', code: 'unreadable', message: String(e && e.message) }))
`

/**
 * Extracts a PDF's text items. Throws `WikiError`s: `encrypted`,
 * `unreadable_pdf`, `too_many_pages`, `timeout`, or `cancelled` (client gone).
 */
export function readPdf(bytes: Uint8Array, opts: ReadPdfOptions): Promise<PdfRaw> {
  const paths = pdfjsPaths()
  // The worker gets its own copy; the caller keeps `bytes`.
  const copy = new Uint8Array(bytes)
  const worker = new Worker(WORKER_SOURCE, {
    eval: true,
    workerData: { ...paths, bytes: copy, maxPages: opts.maxPages },
    transferList: [copy.buffer as ArrayBuffer],
    resourceLimits: { maxOldGenerationSizeMb: opts.maxHeapMb, maxYoungGenerationSizeMb: 64 },
    stdout: true,
    stderr: true,
    env: {},
  })
  // pdf.js warns about optional canvas support it doesn't need for text; drop it.
  worker.stdout.resume()
  worker.stderr.resume()

  return new Promise<PdfRaw>((resolve, reject) => {
    const raw: PdfRaw = { numPages: 0, info: {}, outline: [], pages: [] }
    let settled = false
    const finish = (err: WikiError | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      void worker.terminate()
      if (err) reject(err)
      else resolve(raw)
    }
    const unreadable = () => new WikiError(422, 'unreadable_pdf', 'This PDF couldn’t be read. It may be damaged.')
    const timer = setTimeout(() => finish(new WikiError(504, 'timeout', 'This PDF took too long to convert.')), opts.timeoutMs)
    const onAbort = () =>
      finish(opts.signal?.reason instanceof WikiError ? opts.signal.reason : new WikiError(499, 'cancelled', 'Cancelled.'))
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    if (opts.signal?.aborted) onAbort()

    worker.on('message', (m: { type: string; [k: string]: unknown }) => {
      if (m.type === 'open') {
        raw.numPages = m.numPages as number
        raw.info = m.info as PdfInfo
        if (raw.numPages > opts.maxPages) {
          return finish(
            new WikiError(413, 'too_many_pages', `This PDF has ${raw.numPages} pages. The limit is ${opts.maxPages}: split it into parts.`),
          )
        }
        if (raw.numPages < 1) return finish(unreadable())
        opts.onPage?.(0, raw.numPages)
      } else if (m.type === 'outline') {
        raw.outline = m.outline as PdfOutlineEntry[]
      } else if (m.type === 'page') {
        raw.pages.push({ width: m.width as number, height: m.height as number, items: m.items as PdfItem[] })
        opts.onPage?.(raw.pages.length, raw.numPages)
      } else if (m.type === 'done') {
        finish(null)
      } else if (m.type === 'error') {
        finish(
          m.code === 'encrypted'
            ? new WikiError(422, 'encrypted', 'This PDF is password-protected. Save an unlocked copy and try again.')
            : unreadable(),
        )
      }
    })
    // Out of memory (ERR_WORKER_OUT_OF_MEMORY) or a crash inside pdf.js.
    worker.on('error', () => finish(unreadable()))
    worker.on('exit', () => finish(unreadable()))
  })
}
