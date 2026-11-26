<script setup lang="ts">
import { loadViewer, type PDFDocumentProxy } from '~/utils/pdf'
import { findIgnoringWhitespace, groupHover, rangeOffsets, unwrapAll, wrapTextRange } from '~/utils/highlight'
import type { PdfMark } from '~~/shared/types'

const props = defineProps<{
  doc: PDFDocumentProxy
  selectedPages: number[]
  marks: PdfMark[]
  /** Just reading (a wiki source's original, F4.15): no page checkboxes, no "Ask about selection". */
  viewOnly?: boolean
}>()
const emit = defineEmits<{
  askSelection: [payload: { page: number; text: string; start?: number; end?: number }]
  togglePage: [page: number]
  openThread: [threadId: string]
  /** Pages are measured and laid out; `reveal(page)` works from here on. */
  ready: []
}>()

const scroller = ref<HTMLElement>()
const scale = ref(1)
const sizes = ref<{ width: number; height: number }[]>([])
const pageEls = new Map<number, HTMLElement>()
const rendered = new Map<number, number>() // page -> scale it was rendered at
const tasks = new Map<number, { cancel(): void }>()
// pdf.js's own TextLayerBuilder: besides building the text layer it adds the
// "endOfContent" element and selection tracking that stop a drag across
// blank space from jumping to select the rest of the page.
const textLayers = new Map<number, { cancel(): void }>()
let observer: IntersectionObserver | undefined

const zoomLabel = computed(() => `${Math.round(scale.value * 100)}%`)

async function measure() {
  const out: { width: number; height: number }[] = []
  for (let i = 1; i <= props.doc.numPages; i++) {
    const vp = (await props.doc.getPage(i)).getViewport({ scale: 1 })
    out.push({ width: vp.width, height: vp.height })
  }
  sizes.value = out
  // Fit the first page to the panel width, then again once the pages are laid
  // out: the vertical scrollbar they bring narrows the panel.
  fitWidth()
  await nextTick()
  fitWidth()
}

function fitWidth() {
  const avail = (scroller.value?.clientWidth ?? 800) - 56 // padding, plus the page border
  const width = Math.max(...sizes.value.map((s) => s.width), 1)
  scale.value = Math.max(0.4, Math.min(3, +(avail / width).toFixed(2)))
}

async function renderPage(n: number) {
  const el = pageEls.get(n)
  if (!el || rendered.get(n) === scale.value) return
  rendered.set(n, scale.value)
  tasks.get(n)?.cancel()

  const page = await props.doc.getPage(n)
  const viewport = page.getViewport({ scale: scale.value })
  const dpr = window.devicePixelRatio || 1

  const canvas = document.createElement('canvas')
  canvas.width = Math.floor(viewport.width * dpr)
  canvas.height = Math.floor(viewport.height * dpr)
  canvas.style.width = `${viewport.width}px`
  canvas.style.height = `${viewport.height}px`

  const task = page.render({
    canvas,
    viewport,
    transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
  })
  tasks.set(n, task)
  try {
    await task.promise
  } catch {
    return // cancelled by a newer render
  }
  if (rendered.get(n) !== scale.value) return

  const { TextLayerBuilder } = await loadViewer()
  const builder = new TextLayerBuilder({ pdfPage: page })
  // `images` is optional at runtime (no image text layer); the typings say otherwise.
  await builder.render({ viewport, images: null as never })
  if (rendered.get(n) !== scale.value) return builder.cancel()

  textLayers.get(n)?.cancel()
  textLayers.set(n, builder)
  el.replaceChildren(canvas, builder.div)
  paintMarks(n)
}

// ---- Passages that have a thread: highlighted, and a link to it ----

function textLayerOf(n: number) {
  return pageEls.get(n)?.querySelector<HTMLElement>('.textLayer') ?? null
}

function paintMarks(n: number) {
  const layer = textLayerOf(n)
  if (!layer) return
  unwrapAll(layer, '.pdf-mark')
  // Longer passages first, so a shorter one inside it ends up on top.
  const marks = props.marks
    .filter((m) => m.page === n)
    .sort((a, b) => b.text.length - a.text.length)
  for (const m of marks) {
    const at =
      m.start != null && m.end != null && m.end > m.start
        ? { start: m.start, end: m.end }
        : findIgnoringWhitespace(layer, m.text)
    if (!at) continue
    wrapTextRange(layer, at.start, at.end, () => {
      const span = document.createElement('span')
      span.className = m.active ? 'pdf-mark is-active' : 'pdf-mark'
      span.dataset.thread = m.threadId
      span.title = `Open thread: ${m.title}`
      span.setAttribute('role', 'link')
      return span
    })
  }
}

watch(
  () => props.marks,
  () => pageEls.forEach((_, n) => paintMarks(n)),
  { deep: true },
)

// Hovering any line of a multi-line passage lights up the whole passage.
let stopHover: (() => void) | undefined
onMounted(() => {
  if (scroller.value) stopHover = groupHover(scroller.value, '.pdf-mark', 'thread')
})
onBeforeUnmount(() => stopHover?.())

// ---- "Show in PDF": scroll to a thread's passage and flash it ----

const { request: revealRequest } = usePdfReveal()

watch(revealRequest, (r) => r && reveal(r.page, r.threadId))

async function reveal(page: number, threadId?: string) {
  const pageEl = pageEls.get(page)
  const box = scroller.value
  if (!pageEl || !box) return

  const marksOf = () =>
    threadId ? [...pageEl.querySelectorAll<HTMLElement>(`.pdf-mark[data-thread="${threadId}"]`)] : []

  // Pages render lazily: jump to the page first, then wait for its text
  // layer (and the marks painted into it) to appear.
  let marks = marksOf()
  if (!marks.length) {
    box.scrollTo({ top: pageEl.parentElement!.offsetTop - 8 })
    renderPage(page)
    for (let i = 0; i < 60 && threadId && !marks.length; i++) {
      await new Promise((r) => setTimeout(r, 50))
      marks = marksOf()
    }
  }
  if (!marks.length) return

  // Centre the passage (all its lines) in the panel.
  const hostTop = box.getBoundingClientRect().top
  const rects = marks.map((m) => m.getBoundingClientRect())
  const top = Math.min(...rects.map((r) => r.top))
  const bottom = Math.max(...rects.map((r) => r.bottom))
  box.scrollTo({
    top: box.scrollTop + (top + bottom) / 2 - hostTop - box.clientHeight / 2,
    behavior: 'smooth',
  })
  marks.forEach((m) => {
    m.classList.remove('is-flash')
    void m.offsetWidth // restart the animation
    m.classList.add('is-flash')
  })
  setTimeout(() => marks.forEach((m) => m.classList.remove('is-flash')), 1800)
}

function onScrollerClick(e: MouseEvent) {
  // A drag that selects text is not a click on the link.
  if (window.getSelection()?.toString().trim()) return
  const mark = (e.target as HTMLElement).closest<HTMLElement>('.pdf-mark')
  if (mark?.dataset.thread) emit('openThread', mark.dataset.thread)
}

function observe() {
  observer?.disconnect()
  observer = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (e.isIntersecting) renderPage(Number((e.target as HTMLElement).dataset.page))
      }
    },
    { root: scroller.value, rootMargin: '600px 0px' },
  )
  pageEls.forEach((el) => observer!.observe(el))
}

function setPageEl(n: number, el: unknown) {
  if (el instanceof HTMLElement) pageEls.set(n, el)
  else pageEls.delete(n)
}

function zoom(delta: number) {
  scale.value = Math.max(0.4, Math.min(3, +(scale.value + delta).toFixed(2)))
}

// Re-render visible pages whenever the scale changes.
watch(scale, async () => {
  await nextTick()
  observe()
})

watch(
  () => props.doc,
  async () => {
    rendered.clear()
    textLayers.forEach((t) => t.cancel())
    textLayers.clear()
    await measure()
    await nextTick()
    observe()
    emit('ready')
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  observer?.disconnect()
  tasks.forEach((t) => t.cancel())
  textLayers.forEach((t) => t.cancel())
  document.removeEventListener('pointerup', onPointerUp)
  document.removeEventListener('selectionchange', onSelectionChange)
})

// ---- Text selection -> "Ask about selection" bubble ----
const bubble = ref<{
  x: number
  y: number
  page: number
  text: string
  start?: number
  end?: number
} | null>(null)

// Listen on the document so releasing the mouse outside the PDF still counts.
onMounted(() => {
  document.addEventListener('pointerup', onPointerUp)
  document.addEventListener('selectionchange', onSelectionChange)
})

function onSelectionChange() {
  if (bubble.value && !window.getSelection()?.toString().trim()) bubble.value = null
}

function onPointerUp() {
  // Let the browser finalise the selection first.
  requestAnimationFrame(() => {
    const sel = window.getSelection()
    const text = sel?.toString().trim() ?? ''
    if (!sel || !text || sel.rangeCount === 0 || !scroller.value) {
      bubble.value = null
      return
    }
    const anchor = sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode?.parentElement
    const pageEl = anchor?.closest<HTMLElement>('[data-page]')
    if (!pageEl || !scroller.value.contains(pageEl)) {
      bubble.value = null
      return
    }
    const range = sel.getRangeAt(0)
    const rect = range.getBoundingClientRect()
    const host = scroller.value.getBoundingClientRect()
    // Remember where in the page's text layer the passage is, so it can be
    // highlighted later. Only when the selection stays on one page.
    const layer = pageEl.querySelector('.textLayer')
    const offsets =
      layer && layer.contains(range.startContainer) && layer.contains(range.endContainer)
        ? rangeOffsets(layer, range)
        : null
    bubble.value = {
      x: rect.left + rect.width / 2 - host.left,
      y: rect.top - host.top + scroller.value.scrollTop,
      page: Number(pageEl.dataset.page),
      text,
      start: offsets?.start,
      end: offsets?.end,
    }
  })
}

defineExpose({ reveal })

function askSelection() {
  if (!bubble.value) return
  const { page, text, start, end } = bubble.value
  emit('askSelection', { page, text, start, end })
  window.getSelection()?.removeAllRanges()
  bubble.value = null
}
</script>

<template>
  <section class="pdf">
    <header class="pdf__toolbar">
      <span class="muted">{{ doc.numPages }} pages</span>
      <span class="spacer" />
      <button class="icon-btn" title="Zoom out" @click="zoom(-0.1)">−</button>
      <span class="zoom">{{ zoomLabel }}</span>
      <button class="icon-btn" title="Zoom in" @click="zoom(0.1)">+</button>
      <button class="btn btn--small" title="Fit page to panel width" @click="fitWidth">Fit</button>
    </header>

    <div ref="scroller" class="pdf__scroller" @click="onScrollerClick">
      <div
        v-for="(size, i) in sizes"
        :key="i"
        class="pdf__page-wrap"
        :class="{ 'is-selected': selectedPages.includes(i + 1) }"
      >
        <label class="pdf__page-label">
          <input
            v-if="!viewOnly"
            type="checkbox"
            :checked="selectedPages.includes(i + 1)"
            @change="emit('togglePage', i + 1)"
          />
          Page {{ i + 1 }}
        </label>
        <div
          :ref="(el) => setPageEl(i + 1, el)"
          class="pdf__page"
          :data-page="i + 1"
          :style="{
            width: `${size.width * scale}px`,
            height: `${size.height * scale}px`,
            '--scale-factor': scale,
            '--total-scale-factor': scale,
            '--scale-round-x': '1px',
            '--scale-round-y': '1px',
          }"
        />
      </div>

      <button
        v-if="bubble && !viewOnly"
        class="pdf__bubble"
        :style="{ left: `${bubble.x}px`, top: `${bubble.y}px` }"
        @mousedown.prevent
        @click="askSelection"
      >
        Ask about selection
      </button>
    </div>
  </section>
</template>
