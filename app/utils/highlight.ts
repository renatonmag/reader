// Wrapping spans of text, addressed by character offsets into an element's
// text (the concatenated text nodes, i.e. what Range.toString() measures),
// in marker elements. Used for fork links in messages and thread marks in
// the PDF text layer.

/** Text offsets of a selection range, measured inside `root`, trimmed of surrounding whitespace. */
export function rangeOffsets(root: Node, range: Range) {
  const before = document.createRange()
  before.selectNodeContents(root)
  before.setEnd(range.startContainer, range.startOffset)
  const raw = range.toString()
  const quote = raw.trim()
  const start = before.toString().length + (raw.length - raw.trimStart().length)
  return { quote, start, end: start + quote.length }
}

/** Wraps [start, end) of `root`'s text; one marker per text node it crosses. */
export function wrapTextRange(
  root: Node,
  start: number,
  end: number,
  make: () => HTMLElement,
) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const hits: { node: Text; from: number; to: number }[] = []
  let pos = 0
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const len = n.data.length
    const from = Math.max(start - pos, 0)
    const to = Math.min(end - pos, len)
    if (from < to) hits.push({ node: n, from, to })
    pos += len
    if (pos >= end) break
  }
  for (const { node, from, to } of hits) {
    let piece = node
    if (from > 0) piece = piece.splitText(from)
    if (to - from < piece.data.length) piece.splitText(to - from)
    const el = make()
    piece.replaceWith(el)
    el.append(piece)
  }
  return hits.length > 0
}

/** Removes markers matching `selector`, keeping their text. */
export function unwrapAll(root: HTMLElement, selector: string) {
  const els = root.querySelectorAll(selector)
  if (!els.length) return
  els.forEach((el) => el.replaceWith(...el.childNodes))
  root.normalize()
}

/**
 * Finds `quote` in `root`'s text ignoring all whitespace (PDF text layers and
 * copied selections disagree about spaces and line breaks). Returns offsets
 * in the real text.
 */
export function findIgnoringWhitespace(root: Node, quote: string) {
  const text = textOf(root)
  const needle = quote.replace(/\s+/g, '')
  if (!needle) return null
  let squashed = ''
  const map: number[] = []
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i]!)) continue
    squashed += text[i]
    map.push(i)
  }
  const at = squashed.indexOf(needle)
  if (at === -1) return null
  return { start: map[at]!, end: map[at + needle.length - 1]! + 1 }
}

function textOf(root: Node) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let out = ''
  for (let n = walker.nextNode(); n; n = walker.nextNode()) out += (n as Text).data
  return out
}

/**
 * One highlight is often several marker elements (one per text node it
 * crosses), so CSS :hover would only light up the piece under the mouse.
 * This gives every piece sharing the same `data-<key>` value an `is-hover`
 * class while any of them is hovered. Attach to a container; returns a cleanup.
 */
export function groupHover(root: HTMLElement, selector: string, key: string) {
  let current: string | null = null
  const set = (id: string | null) => {
    if (id === current) return
    if (current) root.querySelectorAll(`${selector}.is-hover`).forEach((el) => el.classList.remove('is-hover'))
    current = id
    if (id) {
      root
        .querySelectorAll<HTMLElement>(selector)
        .forEach((el) => el.dataset[key] === id && el.classList.add('is-hover'))
    }
  }
  const over = (e: Event) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>(selector)
    set(el && root.contains(el) ? (el.dataset[key] ?? null) : null)
  }
  const leave = () => set(null)
  root.addEventListener('mouseover', over)
  root.addEventListener('mouseleave', leave)
  return () => {
    root.removeEventListener('mouseover', over)
    root.removeEventListener('mouseleave', leave)
  }
}
