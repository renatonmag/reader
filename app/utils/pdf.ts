import * as pdfjs from 'pdfjs-dist'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

// pdf_viewer.mjs reads the core library from globalThis.pdfjsLib at import
// time, so it must be loaded (dynamically) after this assignment.
;(globalThis as unknown as { pdfjsLib: typeof pdfjs }).pdfjsLib = pdfjs

let viewerModule: Promise<typeof import('pdfjs-dist/web/pdf_viewer.mjs')> | undefined
export function loadViewer() {
  return (viewerModule ??= import('pdfjs-dist/web/pdf_viewer.mjs'))
}

export { pdfjs }
export type { PDFDocumentProxy }

export function loadPdf(data: ArrayBuffer) {
  // pdf.js transfers the buffer to the worker, so hand it a copy.
  // No XFA forms and no PDF scripts (pdf.js runs none without a scripting manager): sources are untrusted (F4).
  return pdfjs.getDocument({ data: new Uint8Array(data.slice(0)), enableXfa: false }).promise
}

export async function getPageText(doc: PDFDocumentProxy, pageNumber: number) {
  const page = await doc.getPage(pageNumber)
  const content = await page.getTextContent()
  let out = ''
  for (const item of content.items) {
    if (!('str' in item)) continue
    out += item.str
    out += item.hasEOL ? '\n' : ' '
  }
  return out.replace(/[ \t]+\n/g, '\n').replace(/ {2,}/g, ' ').trim()
}

export async function getPagesText(doc: PDFDocumentProxy, pages: number[]) {
  const parts = await Promise.all(
    pages.map(async (p) => `--- Page ${p} ---\n${await getPageText(doc, p)}`),
  )
  return parts.join('\n\n')
}
