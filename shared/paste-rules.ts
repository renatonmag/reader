// Paste rules for pasted-text sources (F5): what a paste keeps and what it
// loses. The editor applies the link, image and HTML rules to a paste as it
// lands (MarkdownEditor's paste transform), and the server applies all of
// them again on every save (`cleanText`), so what the owner sees is what is
// on disk. Plain TS: imported by the app and the server.
import type { Nodes, Parent, Root, RootContent } from 'mdast'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import remarkStringify from 'remark-stringify'
import { unified } from 'unified'
import { SKIP, visit } from 'unist-util-visit'

/** Query parameters that only track the click. */
export const TRACKING_PARAM = /^(utm_[a-z0-9_]*|fbclid|gclid|dclid|gbraid|wbraid|msclkid|mc_eid|mc_cid|igshid|_hsenc|_hsmi|yclid)$/i

/**
 * A link target the source may keep: `http:`, `https:`, `mailto:` or a
 * `#anchor`, with tracking parameters removed. Anything else (`javascript:`,
 * `data:`, `file:`, relative paths from the page it was copied from) is null:
 * keep the link's text, drop the link.
 */
export function cleanHref(href: string): string | null {
  const h = href.trim()
  if (/^#[^\s]*$/.test(h)) return h
  let u: URL
  try {
    u = new URL(h)
  } catch {
    return null
  }
  if (u.protocol === 'mailto:') return h
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  const tracking = [...u.searchParams.keys()].filter((k) => TRACKING_PARAM.test(k))
  if (!tracking.length) return h
  for (const k of tracking) u.searchParams.delete(k)
  return u.toString()
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" }

/** The text of a piece of raw HTML: scripts, styles and comments dropped, tags removed, common entities decoded. */
export function htmlText(html: string) {
  return html
    .replace(/<(script|style|template|noscript)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+\d*);/gi, (m, e: string) => {
      const k = e.toLowerCase()
      if (ENTITIES[k]) return ENTITIES[k]
      if (k.startsWith('#x')) return String.fromCodePoint(parseInt(k.slice(2), 16) || 0xfffd)
      if (k.startsWith('#')) return String.fromCodePoint(Number(k.slice(1)) || 0xfffd)
      return m
    })
}

/** What an image becomes: a short note with its alt text, or nothing. */
export const imageNote = (alt: string | null | undefined) => {
  const a = (alt ?? '').replace(/\s+/g, ' ').trim()
  return a ? `[Image: ${a}]` : ''
}

/** Non-breaking spaces become spaces; zero-width characters go. */
export const tidyText = (s: string) => s.replace(/ /g, ' ').replace(/[​-‍⁠﻿]/g, '')

/** F3's `tidy`: no trailing spaces, at most one blank line in a row, trimmed, one final newline. */
export function tidyMarkdown(md: string) {
  const t = md
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return t ? `${t}\n` : ''
}

const parser = unified().use(remarkParse).use(remarkGfm)
const printer = unified().use(remarkStringify, { bullet: '-', emphasis: '*', strong: '*', rule: '-', fences: true, listItemIndent: 'one' }).use(remarkGfm)

const PHRASING_PARENTS = new Set(['paragraph', 'heading', 'emphasis', 'strong', 'delete', 'link', 'linkReference', 'tableCell'])

/** Front matter at the top of a paste becomes a fenced `yaml` block, so it can't clash with the file's own. */
function fenceFrontMatter(md: string) {
  const m = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(md)
  return m ? { md: `\`\`\`yaml\n${m[1]}\n\`\`\`\n${md.slice(m[0].length)}`, changed: true } : { md, changed: false }
}

/** Applies the paste rules to a markdown tree in place. Returns whether anything changed. */
export function applyPasteRules(tree: Root): boolean {
  let changed = false
  const badDefinitions = new Set<string>()

  visit(tree, (node, index, parent) => {
    if (index === undefined || !parent) return
    const p = parent as Parent
    const replace = (...with_: RootContent[]) => {
      p.children.splice(index, 1, ...(with_ as never[]))
      changed = true
      return [SKIP, index] as [typeof SKIP, number]
    }
    switch (node.type) {
      case 'html': {
        // Milkdown writes a kept empty line as a lone `<br />`: harmless, and the editor's own.
        if (/^<br\s*\/?>$/i.test(node.value.trim())) return
        const text = tidyText(htmlText(node.value)).trim()
        if (PHRASING_PARENTS.has(p.type)) return replace(...(text ? [{ type: 'text', value: text } as RootContent] : []))
        return replace(...(text ? [{ type: 'paragraph', children: [{ type: 'text', value: text }] } as RootContent] : []))
      }
      case 'image':
      case 'imageReference': {
        const note = imageNote(node.alt)
        return replace(...(note ? [{ type: 'emphasis', children: [{ type: 'text', value: note }] } as RootContent] : []))
      }
      case 'link': {
        const href = cleanHref(node.url)
        if (href === null) return replace(...(node.children as RootContent[]))
        if (href !== node.url) {
          node.url = href
          changed = true
        }
        return
      }
      case 'definition': {
        const href = cleanHref(node.url)
        if (href === null) {
          badDefinitions.add(node.identifier)
          return replace()
        }
        if (href !== node.url) {
          node.url = href
          changed = true
        }
        return
      }
    }
  })

  if (badDefinitions.size) {
    visit(tree, 'linkReference', (node, index, parent) => {
      if (index === undefined || !parent || !badDefinitions.has(node.identifier)) return
      ;(parent as Parent).children.splice(index, 1, ...(node.children as never[]))
      changed = true
      return [SKIP, index]
    })
  }
  return changed
}

/** Text of a node, with blocks and inline pieces separated by spaces (for word counts and titles). */
function textOf(node: Nodes): string {
  if ('value' in node && typeof node.value === 'string' && node.type !== 'html') return node.value
  if ('children' in node) return (node.children as Nodes[]).map(textOf).join(' ')
  return ''
}

const words = (s: string) => s.match(/\S+/g)?.length ?? 0

export interface CleanedText {
  /** The body as it should be on disk. */
  markdown: string
  /** True when the rules changed the content (not just whitespace): the editor should show `markdown`. */
  changed: boolean
  /** The first `#` heading, else the first line of text (120 characters), else "Untitled". */
  title: string
  /** Words outside the title heading. */
  wordCount: number
  /** The body without its title heading, for the same-text check. */
  hashInput: string
}

export const UNTITLED = 'Untitled'

/**
 * Cleans a text source's body (F5): fences pasted front matter, drops raw
 * HTML, images and unsafe links, removes tracking parameters, tidies
 * whitespace. Markdown the rules don't touch is kept as written, so the
 * editor's own serialization round-trips byte for byte.
 */
export function cleanText(input: string): CleanedText {
  const fm = fenceFrontMatter(input.replace(/\r\n?/g, '\n'))
  const tree = parser.parse(fm.md) as Root
  const changed = applyPasteRules(tree) || fm.changed
  const markdown = tidyMarkdown(tidyText(changed ? String(printer.stringify(tree)) : fm.md))

  const finalTree = changed ? (parser.parse(markdown) as Root) : tree
  const first = finalTree.children[0]
  const titleNode = first?.type === 'heading' && first.depth === 1 ? first : null
  const heading = finalTree.children.find((n) => n.type === 'heading' && n.depth === 1)
  let title = heading ? tidyText(textOf(heading)).replace(/\s+/g, ' ').trim() : ''
  if (!title) {
    const firstText = finalTree.children.filter((n) => n.type !== 'code' && n.type !== 'html').map((n) => textOf(n).trim()).find(Boolean) ?? ''
    title = firstText.split('\n')[0]!.replace(/\s+/g, ' ').trim().slice(0, 120)
  }
  title = title.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 200) || UNTITLED

  const body = finalTree.children.filter((n) => n !== titleNode)
  const wordCount = body.reduce((sum, n) => sum + words(textOf(n)), 0)
  const hashInput = titleNode ? markdown.replace(/^[^\n]*\n?/, '').trim() : markdown.trim()
  return { markdown, changed, title, wordCount, hashInput }
}
