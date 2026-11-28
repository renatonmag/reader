// Page checks (PRD *Page checks (warnings)*): pure functions run on each page
// a run put when it ends. Problems are warnings, never refusals.
import type { RunWarning } from '../../../shared/types'

/** The `type` values in SCHEMA.md's *Page types* table, or [] if it has none. */
export function schemaPageTypes(schema: string | null): string[] {
  if (!schema) return []
  const m = /^##\s+Page types\s*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/m.exec(schema)
  if (!m) return []
  const types: string[] = []
  for (const line of m[1]!.split('\n')) {
    const cell = /^\|\s*`?([a-z0-9][a-z0-9-]*)`?\s*\|/.exec(line)
    if (cell && !/^-+$/.test(cell[1]!) && cell[1] !== 'type') types.push(cell[1]!)
  }
  return types
}

export interface FrontMatter {
  fields: Record<string, string | string[]>
  /** The markdown after the front matter. */
  body: string
}

const unquote = (v: string) => {
  const t = v.trim()
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) return t.slice(1, -1)
  return t
}

/** A small YAML subset: `key: value`, `key: [a, b]`, and `key:` followed by `- item` lines. Comments dropped. */
export function parseFrontMatter(markdown: string): FrontMatter | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(markdown)
  if (!m) return null
  const fields: FrontMatter['fields'] = {}
  let listKey: string | null = null
  for (const raw of m[1]!.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '')
    const item = /^\s+-\s+(.*)$/.exec(line) ?? /^-\s+(.*)$/.exec(line)
    if (item && listKey) {
      ;(fields[listKey] as string[]).push(unquote(item[1]!))
      continue
    }
    const kv = /^([\w-]+):\s*(.*)$/.exec(line)
    if (!kv) continue
    const [, key, value] = kv as unknown as [string, string, string]
    listKey = null
    if (value === '') {
      fields[key] = []
      listKey = key
    } else if (value.startsWith('[') && value.endsWith(']')) {
      fields[key] = value
        .slice(1, -1)
        .split(',')
        .map(unquote)
        .filter(Boolean)
    } else fields[key] = unquote(value)
  }
  return { fields, body: markdown.slice(m[0].length) }
}

/** `../raw/x.md#a`, `raw/x.md`, `/raw/x.md` → `raw/x.md`; null if it isn't a link into raw/. */
export function rawTarget(href: string): string | null {
  const clean = href.trim().replace(/^<|>$/g, '').split(/[?#]/)[0]!
  const m = /^(?:\.\.\/|\.\/|\/)*(raw\/[^\s)]+\.md)$/.exec(clean)
  return m ? m[1]! : null
}

const LINK = /\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g
const WIKILINK = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g

/** `[[slug]]` targets in a page. */
export function wikilinks(markdown: string) {
  return [...markdown.matchAll(WIKILINK)].map((m) => m[1]!.trim())
}

/** A wikilink's slug → page path, if such a page exists. Matches `wiki/<slug>.md` or a nested `wiki/**\/<slug>.md`. */
export function resolveWikilink(slug: string, pages: Set<string>): string | null {
  const s = slug.replace(/\.md$/, '').replace(/^wiki\//, '')
  if (pages.has(`wiki/${s}.md`)) return `wiki/${s}.md`
  for (const p of pages) if (p.endsWith(`/${s}.md`)) return p
  return null
}

export interface CheckContext {
  /** Page types from SCHEMA.md; empty = any string. */
  pageTypes: string[]
  /** Every `raw/*.md` that exists. */
  sources: Set<string>
  /** Every page that exists after the run. */
  pages: Set<string>
}

const stripCode = (md: string) => md.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '')

/** The warnings for one page. */
export function checkPage(path: string, markdown: string, ctx: CheckContext): RunWarning[] {
  const out: string[] = []
  const fm = parseFrontMatter(markdown)
  const body = stripCode(fm?.body ?? markdown)
  if (!fm) out.push('no front matter')
  else {
    const f = fm.fields
    const type = typeof f.type === 'string' ? f.type : ''
    if (!type) out.push('front matter is missing `type`')
    else if (ctx.pageTypes.length && !ctx.pageTypes.includes(type)) out.push(`front matter \`type\` is "${type}", not one of ${ctx.pageTypes.join(', ')}`)
    const sources = Array.isArray(f.sources) ? f.sources : typeof f.sources === 'string' && f.sources ? [f.sources] : []
    if (!sources.length) out.push('front matter is missing `sources`')
    for (const s of sources) {
      const t = rawTarget(s)
      if (!t) out.push(`front matter source ${s} isn't a raw/*.md file`)
      else if (!ctx.sources.has(t)) out.push(`front matter cites ${t}, which doesn't exist`)
    }
    if (typeof f.updated !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(f.updated)) out.push('front matter is missing `updated` (YYYY-MM-DD)')
    if (typeof f.confidence !== 'string' || !['high', 'medium', 'low'].includes(f.confidence)) out.push('front matter is missing `confidence`')
  }

  const lines = body.split('\n')
  const titleAt = lines.findIndex((l) => l.trim() !== '')
  if (titleAt < 0 || !/^#\s+\S/.test(lines[titleAt]!)) out.push('no title heading')
  else {
    const next = lines.slice(titleAt + 1).find((l) => l.trim() !== '')
    if (!next || /^#{1,6}\s/.test(next)) out.push('no summary paragraph after the title')
  }

  const sourcesSection = /^##\s+Sources\s*$([\s\S]*?)(?=^#{1,2}\s|(?![\s\S]))/m.exec(body)
  if (!sourcesSection) out.push('no Sources section')
  else if (fm) {
    const listed = new Set([...sourcesSection[1]!.matchAll(LINK)].map((m) => rawTarget(m[2]!)).filter(Boolean))
    const sources = Array.isArray(fm.fields.sources) ? fm.fields.sources : []
    for (const s of sources) {
      const t = rawTarget(s)
      if (t && !listed.has(t)) out.push(`Sources section doesn't list ${t}`)
    }
  }

  const links = [...body.matchAll(LINK)]
  const rawLinks = links.map((m) => rawTarget(m[2]!)).filter((t): t is string => !!t)
  if (!rawLinks.length) out.push('no links into raw/')
  for (const t of new Set(rawLinks)) if (!ctx.sources.has(t)) out.push(`cites ${t}, which doesn't exist`)

  if (/<\/?[a-zA-Z][\w-]*(\s[^>]*)?\/?>/.test(body)) out.push('contains HTML')
  if (links.some((m) => /^\s*(javascript|data|vbscript):/i.test(m[2]!))) out.push('contains a javascript: or data: link')
  if (/!\[[^\]]*\]\(/.test(body)) out.push('contains an image')

  for (const slug of new Set(wikilinks(body))) {
    if (!resolveWikilink(slug, ctx.pages)) out.push(`links to [[${slug}]], which doesn't exist`)
  }
  return out.map((text) => ({ path, text: `${path}: ${text}` }))
}

/** The page's `# Title`, or its file name. */
export function pageTitle(path: string, markdown: string) {
  const fm = parseFrontMatter(markdown)
  const body = fm?.body ?? markdown
  const h = /^#\s+(.+?)\s*#*\s*$/m.exec(body)
  return h ? h[1]!.trim() : path.split('/').pop()!.replace(/\.md$/, '')
}

/** The first sentence of the summary paragraph, for an index entry. */
export function pageSummary(markdown: string) {
  const fm = parseFrontMatter(markdown)
  const lines = (fm?.body ?? markdown).split('\n')
  const titleAt = lines.findIndex((l) => /^#\s/.test(l))
  const para: string[] = []
  for (const l of lines.slice(titleAt + 1)) {
    if (!l.trim()) {
      if (para.length) break
      continue
    }
    if (/^#{1,6}\s/.test(l)) break
    para.push(l.trim())
  }
  const text = para
    .join(' ')
    // Citations like ([source](../raw/x.md#a)) don't belong in a one-line summary.
    .replace(/\s*\(\s*\[[^\]]*\]\([^)]*\)\s*\)/g, '')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\s*\(\s*\)/g, '')
  const first = /^(.+?[.!?])(\s|$)/.exec(text)?.[1] ?? text
  return first.slice(0, 200).trim()
}

/** The slug an index entry uses for a page: `wiki/a/b.md` → `a/b`. */
export const pageSlug = (path: string) => path.replace(/^wiki\//, '').replace(/\.md$/, '')

/**
 * Index fix-up (PRD *Finishing a run*, step 5): adds an entry for each page
 * that isn't listed and removes entries for deleted pages. Returns the new
 * index and what changed, or null if nothing did.
 */
export function fixIndex(
  index: string,
  present: { path: string; markdown: string }[],
  deleted: string[],
): { index: string; added: string[]; removed: string[] } | null {
  const listed = (p: string) => {
    const slug = pageSlug(p)
    const esc = slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`\\[\\[(wiki/)?${esc}(\\.md)?([|#][^\\]]*)?\\]\\]|\\]\\((\\.?/)?(wiki/)?${esc}\\.md(#[^)]*)?\\)`).test(index)
  }
  const added: string[] = []
  const removed: string[] = []
  let lines = index.split('\n')
  for (const p of deleted) {
    const slug = pageSlug(p).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp(`\\[\\[(wiki/)?${slug}(\\.md)?([|#][^\\]]*)?\\]\\]|\\]\\((\\.?/)?(wiki/)?${slug}\\.md(#[^)]*)?\\)`)
    const before = lines.length
    lines = lines.filter((l) => !(/^\s*[-*]\s/.test(l) && re.test(l)))
    if (lines.length !== before) removed.push(p)
  }
  let next = lines.join('\n')
  const missing = present.filter((f) => !listed(f.path))
  if (missing.length) {
    const entries = missing.map((f) => {
      const summary = pageSummary(f.markdown)
      return `- [[${pageSlug(f.path)}|${pageTitle(f.path, f.markdown)}]]${summary ? `: ${summary}` : ''}`
    })
    const heading = /^##\s+Uncategorized\s*$/m
    if (heading.test(next)) next = next.replace(heading, (h) => `${h}\n\n${entries.join('\n')}`)
    else next = `${next.replace(/\s*$/, '')}\n\n## Uncategorized\n\n${entries.join('\n')}\n`
    added.push(...missing.map((f) => f.path))
  }
  if (!added.length && !removed.length) return null
  return { index: next, added, removed }
}

/** The last `Summary:` line of the agent's final message, cut to 200 characters. */
export function summaryLine(text: string | null | undefined): string | null {
  if (!text) return null
  const lines = [...text.matchAll(/^\s*\**Summary:?\**:?\s*(.+)$/gim)]
  const last = lines.at(-1)?.[1]?.replace(/\*+$/, '').trim()
  return last ? last.slice(0, 200) : null
}
