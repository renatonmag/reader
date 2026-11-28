// The editor side of F5's paste rules: a ProseMirror plugin for editable text
// sources. Whatever lands in the doc (a paste, a drop, typing) is checked in
// the changed ranges only: images become `[Image: alt]` notes, raw HTML
// becomes its text, unsafe links lose the link and keep the text, tracking
// parameters go. It also fills an empty title from a paste and shows the
// placeholders. The server applies the same rules (shared/paste-rules.ts).
import { $prose } from '@milkdown/kit/utils'
import type { Mark, Node as PmNode, Schema } from '@milkdown/kit/prose/model'
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet, type EditorView } from '@milkdown/kit/prose/view'
import { cleanHref, htmlText, imageNote, tidyText } from '~~/shared/paste-rules'

export interface SourceEditorOptions {
  /** Shown in an empty first heading. */
  titlePlaceholder: string
  /** Shown in the empty body under it. */
  bodyPlaceholder: string
}

const key = new PluginKey<{ pendingTitle: string | null }>('f5-source-editor')

/** Ranges of `state.doc` that `trs` changed. */
function changedRanges(trs: readonly Transaction[]) {
  let ranges: [number, number][] = []
  for (const tr of trs) {
    if (!tr.docChanged) continue
    ranges = ranges.map(([a, b]) => [tr.mapping.map(a, -1), tr.mapping.map(b, 1)] as [number, number])
    tr.mapping.maps.forEach((map, i) => {
      map.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
        const rest = tr.mapping.slice(i + 1)
        ranges.push([rest.map(newStart, -1), rest.map(newEnd, 1)])
      })
    })
  }
  return ranges
}

const isLinkMark = (m: Mark) => m.type.name === 'link'

/** The paste rules on the nodes in `ranges`, as one transaction (or null if nothing needs fixing). */
function cleanRanges(state: EditorState, ranges: [number, number][]) {
  const { schema } = state
  type Fix = { from: number; to: number; apply: (tr: Transaction) => void }
  const fixes: Fix[] = []
  const seen = new Set<number>()
  const size = state.doc.content.size
  for (const [a, b] of ranges) {
    const from = Math.max(0, Math.min(a, size))
    const to = Math.max(from, Math.min(b, size))
    state.doc.nodesBetween(from, to, (node, pos) => {
      if (seen.has(pos)) return false
      seen.add(pos)
      const name = node.type.name
      if (name === 'image') {
        const note = imageNote(node.attrs.alt)
        fixes.push({ from: pos, to: pos + node.nodeSize, apply: (tr) => replaceWithText(tr, schema, pos, node, note, true) })
        return false
      }
      if (name === 'html') {
        const value = String(node.attrs.value ?? '')
        if (/^<br\s*\/?>$/i.test(value.trim())) return false
        const text = tidyText(htmlText(value)).trim()
        fixes.push({ from: pos, to: pos + node.nodeSize, apply: (tr) => replaceWithText(tr, schema, pos, node, text, false) })
        return false
      }
      if (node.isText) {
        const link = node.marks.find(isLinkMark)
        if (link) {
          const href = cleanHref(String(link.attrs.href ?? ''))
          if (href !== link.attrs.href) {
            const end = pos + node.nodeSize
            fixes.push({
              from: pos,
              to: end,
              apply: (tr) => {
                tr.removeMark(pos, end, link.type)
                if (href !== null) tr.addMark(pos, end, link.type.create({ ...link.attrs, href }))
              },
            })
          }
        }
      }
      return true
    })
  }
  if (!fixes.length) return null
  const tr = state.tr
  // Back to front, so earlier positions stay valid.
  fixes.sort((x, y) => y.from - x.from).forEach((f) => f.apply(tr))
  return tr
}

function replaceWithText(tr: Transaction, schema: Schema, pos: number, node: PmNode, text: string, emphasis: boolean) {
  const end = pos + node.nodeSize
  if (!text) {
    tr.delete(pos, end)
    return
  }
  if (node.isInline) {
    const marks = emphasis && schema.marks.emphasis ? [schema.marks.emphasis.create()] : []
    tr.replaceWith(pos, end, schema.text(text, marks))
  } else {
    tr.replaceWith(pos, end, schema.nodes.paragraph!.create(null, schema.text(text)))
  }
}

const emptyTitle = (state: EditorState) => {
  const first = state.doc.firstChild
  return !!first && first.type.name === 'heading' && first.attrs.level === 1 && first.content.size === 0
}

/** A title for an empty heading, from what's being pasted: its first heading, else its first line. */
function titleFromClipboard(data: DataTransfer | null) {
  if (!data) return null
  const html = data.getData('text/html')
  if (html) {
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const h = doc.querySelector('h1, h2, h3, h4, h5, h6')?.textContent?.replace(/\s+/g, ' ').trim()
    if (h) return h.slice(0, 200)
  }
  const text = data.getData('text/plain') || (html ? new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '' : '')
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const heading = lines.find((l) => /^#{1,6}\s+\S/.test(l))
  const line = (heading ?? lines[0] ?? '').replace(/^#{1,6}\s+/, '').replace(/[*_`]/g, '').trim()
  return line ? line.slice(0, 120) : null
}

/** Puts `title` in the empty first heading, or a new one at the top if the paste replaced it. */
function fillTitle(state: EditorState, title: string) {
  const { schema } = state
  const heading = schema.nodes.heading
  if (!heading) return null
  const first = state.doc.firstChild
  if (first && first.type === heading && first.attrs.level === 1) {
    if (first.content.size) return null
    return state.tr.insertText(title, 1, 1)
  }
  return state.tr.insert(0, heading.create({ level: 1 }, schema.text(title)))
}

export function sourceEditorPlugin(opts: SourceEditorOptions) {
  return $prose(
    () =>
      new Plugin({
        key,
        state: {
          init: (): { pendingTitle: string | null } => ({ pendingTitle: null }),
          apply(tr, value) {
            const meta = tr.getMeta(key) as { pendingTitle: string | null } | undefined
            return meta ?? value
          },
        },
        props: {
          handlePaste(view: EditorView, event: ClipboardEvent) {
            // Leave the paste itself to Milkdown's clipboard plugin; remember a title for the empty heading.
            if (emptyTitle(view.state)) {
              const title = titleFromClipboard(event.clipboardData)
              if (title) view.dispatch(view.state.tr.setMeta(key, { pendingTitle: title }).setMeta('addToHistory', false))
            }
            return false
          },
          decorations(state) {
            const decos: Decoration[] = []
            const first = state.doc.firstChild
            if (emptyTitle(state)) {
              decos.push(Decoration.node(0, first!.nodeSize, { class: 'is-placeholder', 'data-placeholder': opts.titlePlaceholder }))
            }
            // The body placeholder: only a title and at most one empty paragraph.
            const isTitle = first?.type.name === 'heading' && first.attrs.level === 1
            const second = state.doc.childCount === 2 ? state.doc.child(1) : null
            if (isTitle && state.doc.childCount === 1) {
              // No body yet: a hint under the title (Enter or a click below starts the body).
              decos.push(
                Decoration.widget(first.nodeSize, () => {
                  const p = document.createElement('p')
                  p.className = 'is-placeholder md-editor__hint'
                  p.dataset.placeholder = opts.bodyPlaceholder
                  p.setAttribute('aria-hidden', 'true')
                  return p
                }, { side: 1, ignoreSelection: true }),
              )
            } else if (isTitle && second?.type.name === 'paragraph' && second.content.size === 0) {
              const pos = first.nodeSize
              decos.push(Decoration.node(pos, pos + second.nodeSize, { class: 'is-placeholder', 'data-placeholder': opts.bodyPlaceholder }))
            }
            return decos.length ? DecorationSet.create(state.doc, decos) : null
          },
          handleKeyDown(view, event) {
            // Enter in the title goes to the body, like a document title.
            if (event.key !== 'Enter' || event.shiftKey) return false
            const { $from } = view.state.selection
            if ($from.depth !== 1 || $from.index(0) !== 0 || view.state.doc.firstChild?.type.name !== 'heading') return false
            if ($from.parentOffset !== $from.parent.content.size) return false
            const after = view.state.doc.firstChild!.nodeSize
            const next = view.state.doc.maybeChild(1)
            let tr = view.state.tr
            if (!next || next.type.name !== 'paragraph') tr = tr.insert(after, view.state.schema.nodes.paragraph!.create())
            view.dispatch(tr.setSelection(TextSelection.create(tr.doc, after + 1)).scrollIntoView())
            return true
          },
        },
        appendTransaction(trs, _old, state) {
          if (!trs.some((t) => t.docChanged)) return null
          const cleaned = cleanRanges(state, changedRanges(trs))
          const next = cleaned ? state.apply(cleaned) : state
          const pending = key.getState(state)?.pendingTitle
          const titled = pending ? fillTitle(next, pending) : null
          if (!cleaned && !titled && !pending) return null
          const tr = cleaned ?? state.tr
          if (titled) for (const step of titled.steps) tr.step(step)
          return tr.setMeta(key, { pendingTitle: null })
        },
      }),
  )
}
