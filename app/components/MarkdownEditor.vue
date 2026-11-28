<script setup lang="ts">
// A markdown note opened in Milkdown, built from the core packages (no Crepe):
// the editor, the CommonMark + GFM presets, undo history, and a change listener.
// All styling is our own, in main.css under `.md-editor`.
import { Editor, defaultValueCtx, editorViewCtx, editorViewOptionsCtx, rootCtx } from '@milkdown/kit/core'
import { TextSelection } from '@milkdown/kit/prose/state'
import { $prose, getMarkdown, replaceAll } from '@milkdown/kit/utils'
import { Plugin } from '@milkdown/kit/prose/state'
import { commonmark } from '@milkdown/kit/preset/commonmark'
import { gfm } from '@milkdown/kit/preset/gfm'
import { history } from '@milkdown/kit/plugin/history'
import { clipboard } from '@milkdown/kit/plugin/clipboard'
import { listener, listenerCtx } from '@milkdown/kit/plugin/listener'
import { createSlugger } from '~~/shared/heading-anchor'
import { markerPage, pageAnchor } from '~~/shared/page-anchor'
import '@milkdown/kit/prose/view/style/prosemirror.css'
import '@milkdown/kit/prose/tables/style/tables.css'

const props = defineProps<{
  markdown: string
  readonly?: boolean
  /**
   * An editable pasted-text source (F5): the paste rules, a title placeholder
   * in an empty first heading, and this placeholder in the empty body.
   */
  placeholder?: string
  /** Put the cursor in the first block once the editor is ready. */
  autofocus?: boolean
}>()
const emit = defineEmits<{
  /** The doc as markdown; Milkdown sends it about 200 ms after the last change. */
  change: [markdown: string]
  /** Fires on every change at once, before `change`; read the text with `getMarkdown()`. */
  edit: []
}>()

/** Tells the parent about each change right away, so a save loop never misses the last keystrokes. */
const editSignal = $prose(
  () =>
    new Plugin({
      view: () => ({
        update(view, prev) {
          if (view.state.doc !== prev.doc) emit('edit')
        },
      }),
    }),
)

const root = ref<HTMLDivElement>()
let editor: Editor | null = null

onMounted(async () => {
  const make = Editor.make()
    .config((ctx) => {
      ctx.set(rootCtx, root.value!)
      ctx.set(defaultValueCtx, props.markdown)
      ctx.update(editorViewOptionsCtx, (prev) => ({
        ...prev,
        editable: () => !props.readonly,
        attributes: { class: 'md-editor__doc', spellcheck: 'false' },
      }))
      ctx.get(listenerCtx).markdownUpdated((_ctx, md, prev) => {
        if (md !== prev) emit('change', md)
      })
    })
    .use(commonmark)
    .use(gfm)
    .use(history)
    .use(clipboard)
    .use(listener)
  if (!props.readonly) make.use(editSignal)
  if (props.placeholder !== undefined && !props.readonly) {
    make.use(sourceEditorPlugin({ titlePlaceholder: 'Untitled', bodyPlaceholder: props.placeholder }))
  }
  editor = await make.create()
  if (props.readonly) addHeadingAnchors()
  else if (props.autofocus) focus()
})

/** Focuses the editor with the cursor at the end of the first block (the title, for a text source). */
function focus() {
  editor?.action((ctx) => {
    const view = ctx.get(editorViewCtx)
    const first = view.state.doc.firstChild
    if (first?.isTextblock) view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1 + first.content.size)))
    view.focus()
  })
}

/** Replaces the whole doc (the server's cleaned text). Call only when the owner isn't typing. */
function setMarkdown(md: string) {
  editor?.action(replaceAll(md))
}

/** True while the editor has focus. */
const hasFocus = () => !!root.value?.contains(document.activeElement)

/** The doc as markdown now (not debounced). Null before the editor is ready or after it's gone. */
function currentMarkdown(): string | null {
  try {
    return editor ? editor.action(getMarkdown()) : null
  } catch {
    return null
  }
}

defineExpose({ focus, setMarkdown, hasFocus, getMarkdown: currentMarkdown })

/**
 * Read-only view: heading ids that match the ones citations use
 * (raw/<slug>.md#<anchor>), and PDF page markers (F4.6) as dividers with
 * `id="page-N"`.
 */
function addHeadingAnchors() {
  const slug = createSlugger()
  for (const h of root.value?.querySelectorAll('h1, h2, h3, h4, h5, h6') ?? []) {
    h.id = slug(h.textContent?.replace(/\s+/g, ' ').trim() ?? '')
  }
  for (const p of root.value?.querySelectorAll('p') ?? []) {
    const a = p.children.length === 1 && p.firstElementChild?.tagName === 'A' ? p.firstElementChild : null
    if (!a || p.textContent?.trim() !== a.textContent?.trim()) continue
    const n = markerPage(a.textContent ?? '', a.getAttribute('href'))
    if (n === null) continue
    p.id = pageAnchor(n)
    p.classList.add('page-marker')
    p.dataset.page = String(n)
  }
  const hash = decodeURIComponent(location.hash.slice(1))
  if (hash) root.value?.querySelector(`[id="${CSS.escape(hash)}"]`)?.scrollIntoView()
}

onBeforeUnmount(() => {
  editor?.destroy()
  editor = null
})
</script>

<template>
  <div ref="root" class="md-editor" />
</template>
