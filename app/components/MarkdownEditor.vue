<script setup lang="ts">
// A markdown note opened in Milkdown, built from the core packages (no Crepe):
// the editor, the CommonMark + GFM presets, undo history, and a change listener.
// All styling is our own, in main.css under `.md-editor`.
import { Editor, defaultValueCtx, editorViewOptionsCtx, rootCtx } from '@milkdown/kit/core'
import { commonmark } from '@milkdown/kit/preset/commonmark'
import { gfm } from '@milkdown/kit/preset/gfm'
import { history } from '@milkdown/kit/plugin/history'
import { clipboard } from '@milkdown/kit/plugin/clipboard'
import { listener, listenerCtx } from '@milkdown/kit/plugin/listener'
import { createSlugger } from '~~/shared/heading-anchor'
import { markerPage, pageAnchor } from '~~/shared/page-anchor'
import '@milkdown/kit/prose/view/style/prosemirror.css'
import '@milkdown/kit/prose/tables/style/tables.css'

const props = defineProps<{ markdown: string; readonly?: boolean }>()
const emit = defineEmits<{ change: [markdown: string] }>()

const root = ref<HTMLDivElement>()
let editor: Editor | null = null

onMounted(async () => {
  editor = await Editor.make()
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
    .create()
  if (props.readonly) addHeadingAnchors()
})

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
