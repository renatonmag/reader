/// <reference lib="dom" />
// HTML → the F3 source format: Readability picks the article, turndown turns
// it into markdown. Pure functions (no network, no disk), so golden-file tests
// can drive them directly.
import { Readability } from '@mozilla/readability'
import { parseHTML } from 'linkedom'
import TurndownService from 'turndown'
import { gfm } from 'turndown-plugin-gfm'
import { createSlugger } from '../../../shared/heading-anchor'
import { pickImageUrl } from './images'

export const MIN_WORDS = 150

/** Query parameters that only track where a click came from; dropped for dedup. */
const TRACKING = /^(utm_.+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|ref|ref_src|igshid|_hsenc|_hsmi)$/i

/** The submitted URL as fetched: no fragment. */
export function normalizeUrl(url: URL) {
  const u = new URL(url)
  u.hash = ''
  return u
}

/** The dedup key: normalized, tracking parameters removed, default port dropped. */
export function canonicalForm(url: URL) {
  const u = normalizeUrl(url)
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k)
  u.search = u.searchParams.toString() ? `?${u.searchParams.toString()}` : ''
  return u.href
}

export interface PageMeta {
  title: string
  canonicalUrl: string
  siteName?: string
  byline?: string
  published?: string
  lang?: string
}

export interface Extracted {
  meta: PageMeta
  /** Absolute http(s) URLs of the article's images, in document order, without duplicates. */
  imageUrls: string[]
  wordCount: number
  /**
   * Builds the markdown body. `images` maps an image URL to its local file name
   * (`<sha256>.<ext>`) or null when it wasn't saved (then it becomes a link).
   */
  render(images: Map<string, string | null>): string
}

const SAFE_LINK = /^(https?:|mailto:)/i

function attr(doc: Document, selector: string, name = 'content') {
  return doc.querySelector(selector)?.getAttribute(name)?.trim() || undefined
}

function jsonLd(doc: Document): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  for (const s of doc.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const v = JSON.parse(s.textContent ?? '')
      const items = Array.isArray(v) ? v : Array.isArray(v?.['@graph']) ? v['@graph'] : [v]
      for (const i of items) if (i && typeof i === 'object') out.push(i)
    } catch {
      /* ignore broken JSON-LD */
    }
  }
  return out
}

/** YYYY-MM-DD from a date string, if it parses. */
function day(s: unknown) {
  if (typeof s !== 'string') return undefined
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString().slice(0, 10)
}

const words = (text: string) => text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length

/** Makes every link and image URL absolute against the page (or its <base>). */
function absolutize(doc: Document, pageUrl: URL) {
  let base = pageUrl
  const baseHref = doc.querySelector('base[href]')?.getAttribute('href')
  if (baseHref) {
    try {
      base = new URL(baseHref, pageUrl)
    } catch {
      /* keep the page URL */
    }
  }
  const fix = (el: Element, name: string) => {
    const v = el.getAttribute(name)
    if (!v || v.startsWith('#')) return
    try {
      el.setAttribute(name, new URL(v, base).href)
    } catch {
      el.removeAttribute(name)
    }
  }
  for (const a of doc.querySelectorAll('a[href]')) fix(a, 'href')
  // <picture><source srcset> is often the only real image.
  for (const pic of doc.querySelectorAll('picture')) {
    const img = pic.querySelector('img')
    const source = pic.querySelector('source[srcset]')
    if (img && source && !img.getAttribute('srcset')) img.setAttribute('srcset', source.getAttribute('srcset')!)
  }
  for (const img of doc.querySelectorAll('img')) {
    for (const lazy of ['data-src', 'data-original', 'data-lazy-src']) {
      if (!img.getAttribute('src') && img.getAttribute(lazy)) img.setAttribute('src', img.getAttribute(lazy)!)
    }
    // Readability copies lazy-load attributes over src, so they must be absolute too.
    for (const name of ['src', 'data-src', 'data-original', 'data-lazy-src']) fix(img, name)
    for (const name of ['srcset', 'data-srcset']) {
    const srcset = img.getAttribute(name)
    if (srcset) {
      const fixed = srcset
        .split(/,\s+(?=\S)/)
        .map((c: string) => {
          const [u, ...rest] = c.trim().split(/\s+/)
          try {
            return [new URL(u!, base).href, ...rest].join(' ')
          } catch {
            return ''
          }
        })
        .filter(Boolean)
        .join(', ')
      img.setAttribute(name, fixed)
    }
    }
  }
}

/**
 * Wiki-style page furniture and math, before Readability sees the page:
 * "[edit]" links go, and MathML becomes its LaTeX (`alttext`) so formulas stay
 * readable as `$…$` instead of collapsing into a run of symbols.
 */
function cleanSpecialMarkup(doc: Document) {
  const drop = [...doc.querySelectorAll('.mw-editsection, .editsection, .mw-jump-link, img[class*="math-fallback"]')]
  for (const el of drop) el.parentNode?.removeChild(el)
  for (const math of [...doc.querySelectorAll('math')]) {
    // Parsoid (current Wikipedia) keeps the source in data-mw; older markup in alttext.
    let fromDataMw: string | null = null
    try {
      const src = JSON.parse(math.getAttribute('data-mw') ?? 'null')?.body?.extsrc
      if (typeof src === 'string') fromDataMw = src
    } catch {
      /* not JSON */
    }
    const tex =
      fromDataMw ?? math.getAttribute('alttext') ?? math.querySelector('annotation[encoding="application/x-tex"]')?.textContent ?? null
    if (!tex) continue
    const cleaned = tex
      .trim()
      .replace(/^\{\\(?:displaystyle|textstyle)\s*([\s\S]*)\}$/, '$1')
      .trim()
    const block = math.getAttribute('display') === 'block' || /\bmwe-math-element-block\b/.test(math.getAttribute('class') ?? '')
    const span = doc.createElement('span')
    span.setAttribute('data-ingest-tex', block ? 'block' : 'inline')
    span.textContent = cleaned
    // Wikipedia wraps MathML in a span that also holds the fallback image.
    const wrapper = math.closest('.mwe-math-element') ?? math
    wrapper.replaceWith(span)
  }
}

/** Code-block languages survive Readability (which strips classes) as a data attribute. */
function markCodeLanguages(doc: Document) {
  for (const pre of doc.querySelectorAll('pre')) {
    const code = pre.querySelector('code')
    const candidates = [
      code?.getAttribute('class'),
      pre.getAttribute('class'),
      pre.parentElement?.getAttribute('class'),
      code?.getAttribute('data-lang'),
      pre.getAttribute('data-lang'),
      pre.getAttribute('data-language'),
    ]
    for (const c of candidates) {
      if (!c) continue
      const m = /(?:^|\s)(?:language|lang|highlight-source|brush:)-?\s*([\w+#-]+)/i.exec(c) ?? (/^[\w+#-]+$/.test(c) ? [c, c] : null)
      if (m) {
        pre.setAttribute('data-ingest-lang', m[1]!.toLowerCase())
        break
      }
    }
  }
}

function makeTurndown() {
  const td = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
    emDelimiter: '*',
    hr: '---',
    linkStyle: 'inlined',
    // Nothing is ever kept as HTML: anything turndown would keep becomes its text.
    // Set here, not later: `keep` rules (the GFM plugin adds one) copy it when added.
    keepReplacement: (_content, node) => {
      const text = (node as HTMLElement).textContent?.replace(/\s+/g, ' ').trim() ?? ''
      return (node as HTMLElement & { isBlock?: boolean }).isBlock ? `\n\n${text}\n\n` : text
    },
  })
  td.use(gfm)
  td.remove(['script', 'style', 'noscript', 'iframe', 'form', 'button', 'input', 'select', 'textarea', 'object', 'embed', 'svg', 'canvas', 'template'] as never)
  // A literal "<" in text would read as HTML to a markdown renderer.
  const escape = td.escape.bind(td)
  td.escape = (s: string) => escape(s).replace(/</g, '\\<').replace(/>/g, '\\>')

  td.addRule('fencedWithLanguage', {
    filter: (node) => node.nodeName === 'PRE',
    replacement: (_content, node) => {
      const el = node as HTMLElement
      const lang = el.getAttribute('data-ingest-lang') ?? ''
      const code = (el.textContent ?? '').replace(/\n+$/, '')
      const longest = Math.max(2, ...[...code.matchAll(/`+/g)].map((m) => m[0].length))
      const fence = '`'.repeat(longest + 1)
      return `\n\n${fence}${lang}\n${code}\n${fence}\n\n`
    },
  })
  // No superscript in markdown: 10<sup>18</sup> → 10^18^, H<sub>2</sub>O → H~2~O.
  td.addRule('supSub', {
    filter: ['sup', 'sub'],
    replacement: (content, node) => {
      const c = content.trim()
      if (!c) return ''
      // Reference markers like [1] read fine as they are.
      if (/^\\?\[[^\]]*\\?\]$/.test(c) || /^\[\\?\[[^\]]*\\?\]\]\([^)]*\)$/.test(c)) return c
      return node.nodeName === 'SUP' ? `^${c}^` : `~${c}~`
    },
  })
  // LaTeX from MathML, unescaped: $x^2$ inline, $$…$$ on its own lines.
  td.addRule('tex', {
    filter: (node) => node.nodeName === 'SPAN' && (node as HTMLElement).hasAttribute('data-ingest-tex'),
    replacement: (_content, node) => {
      const el = node as HTMLElement
      const tex = (el.textContent ?? '').replace(/\s+/g, ' ').trim()
      if (!tex) return ''
      return el.getAttribute('data-ingest-tex') === 'block' ? `\n\n$$\n${tex}\n$$\n\n` : `$${tex}$`
    },
  })
  td.addRule('images', {
    filter: 'img',
    replacement: (_content, node) => {
      const el = node as HTMLElement
      const src = el.getAttribute('src') ?? ''
      const alt = (el.getAttribute('alt') ?? '').replace(/[[\]\\]/g, '').replace(/\s+/g, ' ').trim()
      if (src.startsWith('assets/')) return `![${alt}](${src})`
      if (/^https?:/i.test(src)) return `[${alt || 'Image'} (not saved)](${src})`
      return alt
    },
  })
  return td
}

/**
 * Extracts the article from a page. Returns null when there's no article to
 * speak of (JS-only pages, login walls): fewer than `MIN_WORDS` words.
 */
export function extractHtml(html: string, pageUrl: URL): Extracted | null {
  const { document: doc } = parseHTML(html)
  absolutize(doc as unknown as Document, pageUrl)
  markCodeLanguages(doc as unknown as Document)
  cleanSpecialMarkup(doc as unknown as Document)

  const d = doc as unknown as Document
  const ld = jsonLd(d)
  const ldArticle = ld.find((i) => /Article|BlogPosting|NewsArticle|Report|TechArticle/.test(String(i['@type']))) ?? ld[0]
  const ldAuthor = (() => {
    const a = ldArticle?.author
    const first = Array.isArray(a) ? a[0] : a
    return typeof first === 'string' ? first : typeof (first as { name?: unknown })?.name === 'string' ? (first as { name: string }).name : undefined
  })()

  let canonical: string | undefined
  const canonicalHref = attr(d, 'link[rel~="canonical"][href]', 'href')
  if (canonicalHref) {
    try {
      const u = new URL(canonicalHref, pageUrl)
      if (u.protocol === 'http:' || u.protocol === 'https:') canonical = u.href
    } catch {
      /* ignore */
    }
  }
  const lang = d.documentElement?.getAttribute('lang')?.trim() || undefined

  const article = new Readability(d, { charThreshold: 300, keepClasses: false }).parse()
  if (!article?.content) return null

  const { document: adoc } = parseHTML(`<!doctype html><html><body><div id="ingest-root">${article.content}</div></body></html>`)
  const root = adoc.getElementById('ingest-root')!
  const text = root.textContent ?? ''
  const wordCount = words(text)
  if (wordCount < MIN_WORDS) return null

  const siteName = attr(d, 'meta[property="og:site_name"]') || article.siteName?.trim() || undefined
  const title =
    stripSiteName(
      (article.title || attr(d, 'meta[property="og:title"]') || d.querySelector('title')?.textContent || '').replace(/\s+/g, ' ').trim(),
      siteName,
    ) || pageUrl.hostname

  // GFM tables need a header row; promote the first row when a table has none.
  for (const table of root.querySelectorAll('table')) {
    const first = table.querySelector('tr')
    if (!first || first.parentElement?.tagName === 'THEAD' || [...first.children].every((c) => c.tagName === 'TH')) continue
    for (const td of [...first.children]) {
      if (td.tagName !== 'TD') continue
      const th = adoc.createElement('th')
      while (td.firstChild) th.appendChild(td.firstChild)
      td.replaceWith(th)
    }
  }

  // Drop the first heading if it only repeats the title; shift the rest so none is above ##.
  const headings = [...root.querySelectorAll('h1, h2, h3, h4, h5, h6')]
  if (headings[0] && headings[0].textContent?.replace(/\s+/g, ' ').trim().toLowerCase() === title.toLowerCase()) {
    headings[0].remove()
    headings.shift()
  }
  const minLevel = Math.min(...headings.map((h) => Number(h.tagName[1])), 6)
  const shift = 2 - minLevel
  for (const h of headings) {
    const level = Math.max(2, Math.min(6, Number(h.tagName[1]) + shift))
    if (level !== Number(h.tagName[1])) {
      const n = adoc.createElement(`h${level}`)
      for (const [k, v] of [...h.attributes].map((a) => [a.name, a.value] as const)) n.setAttribute(k, v)
      while (h.firstChild) n.appendChild(h.firstChild)
      h.replaceWith(n)
    }
  }

  // Anchors for every heading, in document order, as the viewer will compute them.
  const slug = createSlugger()
  slug(title) // the `# title` line comes first, as the viewer sees it
  const anchorById = new Map<string, string>()
  for (const h of root.querySelectorAll('h2, h3, h4, h5, h6')) {
    const anchor = slug(h.textContent?.replace(/\s+/g, ' ').trim() ?? '')
    for (const el of [h, ...h.querySelectorAll('[id], [name]')]) {
      for (const k of ['id', 'name']) {
        const v = el.getAttribute(k)
        if (v && !anchorById.has(v)) anchorById.set(v, anchor)
      }
    }
    // An anchor element just before the heading (<a id=x></a><h2>) also counts.
    const prev = h.previousElementSibling
    const pid = prev && !prev.textContent?.trim() ? prev.getAttribute('id') : null
    if (pid && !anchorById.has(pid)) anchorById.set(pid, anchor)
  }

  // Links: same-page fragments to heading anchors, unsafe schemes unwrapped.
  for (const a of [...root.querySelectorAll('a')]) {
    const href = a.getAttribute('href') ?? ''
    let keep: string | null = null
    if (href.startsWith('#')) {
      const target = anchorById.get(decodeURIComponent(href.slice(1)))
      keep = target ? `#${target}` : null
    } else if (SAFE_LINK.test(href)) {
      keep = href
    }
    if (keep) a.setAttribute('href', keep)
    else a.replaceWith(...a.childNodes)
  }

  const imgs = [...root.querySelectorAll('img')]
  const urlOf = new Map<Element, string | null>()
  const imageUrls: string[] = []
  for (const img of imgs) {
    const u = pickImageUrl(img.getAttribute('src'), img.getAttribute('srcset'))
    const ok = u && /^https?:/i.test(u) ? u : null
    urlOf.set(img, ok)
    if (ok && !imageUrls.includes(ok)) imageUrls.push(ok)
  }

  const meta: PageMeta = {
    title,
    canonicalUrl: canonical ?? pageUrl.href,
    siteName,
    byline: article.byline?.replace(/\s+/g, ' ').trim() || ldAuthor || attr(d, 'meta[name="author"]') || undefined,
    published:
      day(article.publishedTime) ??
      day(attr(d, 'meta[property="article:published_time"]')) ??
      day(ldArticle?.datePublished),
    lang: article.lang?.trim() || lang,
  }

  return {
    meta,
    imageUrls,
    wordCount,
    render(images) {
      for (const img of imgs) {
        const u = urlOf.get(img)
        const local = u ? images.get(u) : null
        img.removeAttribute('srcset')
        img.setAttribute('src', local ? `assets/${local}` : (u ?? ''))
      }
      return makeTurndown().turndown(root.innerHTML)
    },
  }
}

/** "Attention explained | Example Blog" → "Attention explained", when the site name is known. */
function stripSiteName(title: string, siteName?: string) {
  if (!siteName) return title
  for (const sep of [' | ', ' - ', ' — ', ' – ', ' · ', ' :: ']) {
    if (title.endsWith(`${sep}${siteName}`)) return title.slice(0, -(sep.length + siteName.length)).trim()
    if (title.startsWith(`${siteName}${sep}`)) return title.slice(siteName.length + sep.length).trim()
  }
  return title
}

/** For text/plain and text/markdown responses: the text itself is the body. */
export function extractText(text: string, pageUrl: URL): Extracted | null {
  const wordCount = words(text)
  if (wordCount < MIN_WORDS) return null
  const heading = /^#\s+(.+)$/m.exec(text)?.[1]?.trim()
  const title = heading || decodeURIComponent(pageUrl.pathname.split('/').filter(Boolean).pop() ?? '') || pageUrl.hostname
  return {
    meta: { title, canonicalUrl: pageUrl.href },
    imageUrls: [],
    wordCount,
    render: () =>
      text
        .replace(/\r\n?/g, '\n')
        // Keep it pure markdown: no raw HTML tags.
        .replace(/</g, '\\<')
        .replace(heading ? /^#\s+.+$/m : /$^/, '')
        .replace(/^(#{1})(?=\s)/gm, '##')
        .trim(),
  }
}

/** Collapses runs of blank lines and trailing spaces turndown leaves behind. */
export function tidy(markdown: string) {
  return markdown
    .replace(/[ \t]+$/gm, '')
    .replace(/^ +(?=!\[)/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
