<script setup lang="ts">
import { useChat } from '@ai-sdk/vue'
import { DefaultChatTransport, type UIMessage } from 'ai'
import type { Directive } from 'vue'
import type { ChatThread } from '~~/shared/types'
import { groupHover, rangeOffsets, wrapTextRange } from '~/utils/highlight'

const props = defineProps<{ chat: ChatThread; docName: string }>()
const chats = useChats()
const { saveMessages } = chats

// When we come back up from a branch, the parent scrolls to the link that
// leads into it instead of to the bottom.
const focusFork = useState<string | null>('focus-fork', () => null)

// The parent keys this component by chat.id, so each thread gets its own
// useChat instance seeded with its saved history.
const { messages, sendMessage, status, error, stop, regenerate } = useChat({
  id: props.chat.id,
  messages: props.chat.messages,
  transport: new DefaultChatTransport({
    api: '/api/chat',
    // Sent with every request so the server knows what the thread is about.
    // Branches also send the conversation they continue from.
    body: () => ({
      context: props.chat.context,
      docName: props.docName,
      history: props.chat.fork ? chats.history(props.chat.id) : undefined,
      forkQuote: props.chat.fork?.quote,
    }),
  }),
})

const input = ref('')
const inputEl = ref<HTMLTextAreaElement>()
const list = ref<HTMLElement>()
const busy = computed(() => status.value === 'submitted' || status.value === 'streaming')

function submit() {
  const text = input.value.trim()
  if (!text || busy.value) return
  sendMessage({ text })
  input.value = ''
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    submit()
  }
}

watch(status, (s) => {
  if (s === 'ready' || s === 'error') saveMessages(props.chat.id, messages.value)
})

const scrollToBottom = () => list.value?.scrollTo({ top: list.value.scrollHeight })

watch([messages, status], () => nextTick(scrollToBottom), { deep: true })

onMounted(async () => {
  await nextTick()
  const target = focusFork.value
    ? list.value?.querySelector<HTMLElement>(`[data-fork="${focusFork.value}"]`)
    : null
  focusFork.value = null
  if (target) {
    target.scrollIntoView({ block: 'center' })
    target.classList.add('is-flash')
    setTimeout(() => target.classList.remove('is-flash'), 1600)
  } else {
    scrollToBottom()
  }
  inputEl.value?.focus()
})

function textOf(m: UIMessage) {
  return m.parts.map((p) => (p.type === 'text' ? p.text : '')).join('')
}

// Minimal, escape-first formatting for **bold**, `code` and > quotes.
function format(text: string) {
  const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return esc
    .split('\n')
    .map((line) =>
      line.startsWith('&gt; ') ? `<blockquote>${line.slice(5)}</blockquote>` : line,
    )
    .join('\n')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
}

// ---- Branches ----

const lineage = computed(() => chats.path(props.chat.id))
const parent = computed(() => (props.chat.fork ? chats.byId(props.chat.fork.threadId) : null))
const branches = computed(() => chats.children(props.chat.id))
const inherited = computed(() => (props.chat.fork ? chats.history(props.chat.id) : []))
const showInherited = ref(false)

function branchesOf(messageId: string) {
  return branches.value.filter((b) => b.fork!.messageId === messageId)
}

/** Branches whose message no longer exists (e.g. it was regenerated). */
const orphanBranches = computed(() => {
  const ids = new Set(messages.value.map((m) => m.id))
  return branches.value.filter((b) => !ids.has(b.fork!.messageId))
})

/** The whole tree this thread belongs to, flattened depth-first. */
const tree = computed(() => {
  const root = lineage.value[0]
  if (!root) return []
  const out: { thread: ChatThread; depth: number }[] = []
  const walk = (t: ChatThread, depth: number) => {
    out.push({ thread: t, depth })
    chats.children(t.id).forEach((c) => walk(c, depth + 1))
  }
  walk(root, 0)
  return out
})
const showTree = ref(false)

function questions(t: ChatThread) {
  return t.messages.filter((m) => m.role === 'user').length
}

function open(id: string) {
  chats.activeId.value = id
}

function backToParent() {
  if (!parent.value) return
  focusFork.value = props.chat.id
  open(parent.value.id)
}

function openCrumb(t: ChatThread, i: number) {
  // Coming up the path: land on the link into the next branch down.
  const next = lineage.value[i + 1]
  if (next) focusFork.value = next.id
  open(t.id)
}

function removeBranch() {
  const n = chats.descendants(props.chat.id).length
  const extra = n ? ` and the ${n} branch${n > 1 ? 'es' : ''} under it` : ''
  if (confirm(`Delete this branch${extra}? This cannot be undone.`)) chats.remove(props.chat.id)
}

/**
 * Renders a message's HTML, then wraps each branch's span of text in a link.
 * Offsets are in the body's textContent, the same coordinates the selection
 * was measured in.
 */
type RichValue = { html: string; spans: { id: string; start: number; end: number; title: string }[] }
const vRich: Directive<HTMLElement, RichValue> = {
  mounted: (el, { value }) => paint(el, value),
  updated: (el, { value, oldValue }) => {
    if (JSON.stringify(value) !== JSON.stringify(oldValue)) paint(el, value)
  },
}

function paint(el: HTMLElement, { html, spans }: RichValue) {
  el.innerHTML = html
  for (const s of [...spans].sort((a, b) => a.start - b.start)) wrapRange(el, s)
}

function wrapRange(root: HTMLElement, s: RichValue['spans'][number]) {
  wrapTextRange(root, s.start, s.end, () => {
    const span = document.createElement('span')
    span.className = 'fork-link'
    span.dataset.fork = s.id
    span.title = `Open branch: ${s.title}`
    span.setAttribute('role', 'link')
    return span
  })
}

function richFor(m: UIMessage): RichValue {
  return {
    html: format(textOf(m)),
    spans: branchesOf(m.id).map((b) => ({
      id: b.id,
      start: b.fork!.start,
      end: b.fork!.end,
      title: b.title,
    })),
  }
}

function onMessagesClick(e: MouseEvent) {
  // Don't hijack a click that ends a text selection.
  if (window.getSelection()?.toString().trim()) return
  const link = (e.target as HTMLElement).closest<HTMLElement>('[data-fork]')
  if (link?.dataset.fork) open(link.dataset.fork)
}

// ---- Select text in a message -> "Branch from here" ----

const bubble = ref<{
  x: number
  y: number
  messageId: string
  quote: string
  start: number
  end: number
} | null>(null)

function onPointerUp() {
  requestAnimationFrame(() => {
    bubble.value = null
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed || !list.value) return
    const range = sel.getRangeAt(0)
    const bodyOf = (n: Node | null) =>
      (n instanceof Element ? n : n?.parentElement)?.closest<HTMLElement>('[data-message-id]')
    const body = bodyOf(range.startContainer)
    // Only within a single, saved message of this thread.
    if (!body || body !== bodyOf(range.endContainer) || !list.value.contains(body)) return
    const messageId = body.dataset.messageId!
    if (!props.chat.messages.some((m) => m.id === messageId)) return

    const { quote, start, end } = rangeOffsets(body, range)
    if (!quote) return

    const rect = range.getBoundingClientRect()
    const host = list.value.getBoundingClientRect()
    bubble.value = {
      x: rect.left + rect.width / 2 - host.left,
      y: rect.top - host.top + list.value.scrollTop,
      messageId,
      quote,
      start,
      end,
    }
  })
}

function onSelectionChange() {
  if (bubble.value && !window.getSelection()?.toString().trim()) bubble.value = null
}

let stopHover: (() => void) | undefined
onMounted(() => {
  // A fork link split across bold text or lines lights up as one.
  if (list.value) stopHover = groupHover(list.value, '.fork-link', 'fork')
  document.addEventListener('pointerup', onPointerUp)
  document.addEventListener('selectionchange', onSelectionChange)
})
onBeforeUnmount(() => {
  stopHover?.()
  document.removeEventListener('pointerup', onPointerUp)
  document.removeEventListener('selectionchange', onSelectionChange)
})

function branchFromSelection() {
  const b = bubble.value
  if (!b) return
  window.getSelection()?.removeAllRanges()
  bubble.value = null
  chats.fork({ threadId: props.chat.id, ...b })
}

// ---- Context card ----

const contextLabel = computed(() => titleFor(props.chat.context))
const contextText = computed(() =>
  props.chat.context.kind === 'document' ? '' : props.chat.context.text,
)
const showFullContext = ref(false)

// Where this thread's passage is in the PDF. Branches share their root's
// context, and the highlight in the PDF belongs to the root thread.
const { reveal } = usePdfReveal()
const pdfTarget = computed(() => {
  const ctx = props.chat.context
  if (ctx.kind === 'selection') {
    return { page: ctx.page, threadId: chats.rootOf(props.chat.id)?.id, label: 'Show in PDF' }
  }
  if (ctx.kind === 'pages') {
    const first = Math.min(...ctx.pages)
    return { page: first, threadId: undefined, label: `Go to page ${first}` }
  }
  return null
})
function showInPdf() {
  if (pdfTarget.value) reveal(pdfTarget.value.page, pdfTarget.value.threadId)
}
</script>

<template>
  <section class="thread">
    <header class="thread__header">
      <nav v-if="lineage.length > 1" class="crumbs" aria-label="Branch path">
        <template v-for="(t, i) in lineage" :key="t.id">
          <span v-if="i > 0" class="crumbs__sep">›</span>
          <button
            v-if="i < lineage.length - 1"
            class="crumbs__item link-btn"
            :title="t.title"
            @click="openCrumb(t, i)"
          >
            {{ t.title }}
          </button>
          <span v-else class="crumbs__item crumbs__item--current" :title="t.title">{{ t.title }}</span>
        </template>
      </nav>
      <div class="thread__title-row">
        <div class="thread__title">
          <span v-if="chat.fork" class="branch-icon" aria-hidden="true">↳</span>{{ chat.title }}
        </div>
        <button
          v-if="tree.length > 1"
          class="btn btn--small"
          :class="{ 'is-on': showTree }"
          title="Show every branch in this conversation"
          @click="showTree = !showTree"
        >
          Tree · {{ tree.length - 1 }}
        </button>
        <button v-if="chat.fork" class="icon-btn" title="Delete this branch" @click="removeBranch">×</button>
      </div>
      <div class="muted small">{{ docName }}</div>

      <ul v-if="showTree" class="tree">
        <li
          v-for="{ thread: t, depth } in tree"
          :key="t.id"
          class="tree__item"
          :class="{ 'is-active': t.id === chat.id }"
          :style="{ paddingLeft: `${8 + depth * 16}px` }"
          @click="open(t.id); showTree = false"
        >
          <span class="tree__icon" aria-hidden="true">{{ depth === 0 ? '●' : '↳' }}</span>
          <span class="tree__title">{{ t.title }}</span>
          <span class="muted small">{{ questions(t) }}</span>
        </li>
      </ul>
    </header>

    <div ref="list" class="thread__messages" @click="onMessagesClick">
      <div class="context-card">
        <div class="context-card__head">
          <div class="context-card__label">Context · {{ contextLabel }}</div>
          <button
            v-if="pdfTarget"
            class="btn btn--small context-card__goto"
            title="Scroll the PDF to this passage"
            @click="showInPdf"
          >
            {{ pdfTarget.label }} →
          </button>
        </div>
        <p v-if="!contextText" class="muted">Questions here are about the whole document.</p>
        <template v-else>
          <p class="context-card__text" :class="{ clamp: !showFullContext }">{{ contextText }}</p>
          <button
            v-if="contextText.length > 280"
            class="link-btn"
            @click="showFullContext = !showFullContext"
          >
            {{ showFullContext ? 'Show less' : 'Show all' }}
          </button>
        </template>
      </div>

      <div v-if="chat.fork" class="fork-card">
        <div class="fork-card__label">
          Branched from
          <button class="link-btn" @click="backToParent">{{ parent?.title ?? 'parent thread' }}</button>
        </div>
        <blockquote class="fork-card__quote">{{ chat.fork.quote }}</blockquote>
        <button v-if="inherited.length" class="link-btn small" @click="showInherited = !showInherited">
          {{ showInherited ? 'Hide' : 'Show' }} the {{ inherited.length }} earlier message{{ inherited.length > 1 ? 's' : '' }} this branch continues from
        </button>
        <div v-if="showInherited" class="fork-card__history">
          <div v-for="m in inherited" :key="m.id" class="msg msg--inherited" :class="`msg--${m.role}`">
            <div class="msg__role">{{ m.role === 'user' ? 'You' : 'Assistant' }}</div>
            <!-- eslint-disable-next-line vue/no-v-html -- input is escaped in format() -->
            <div class="msg__body" v-html="format(textOf(m))" />
          </div>
        </div>
      </div>

      <p v-if="messages.length === 0" class="muted empty-hint">
        <template v-if="chat.fork">Ask anything about the passage above.</template>
        <template v-else>
          Ask anything about this {{ chat.context.kind === 'selection' ? 'passage' : chat.context.kind === 'pages' ? 'selection of pages' : chat.context.kind === 'note' ? 'note' : 'document' }}.
        </template>
      </p>

      <div v-for="m in messages" :key="m.id" class="msg" :class="`msg--${m.role}`">
        <div class="msg__role">{{ m.role === 'user' ? 'You' : 'Assistant' }}</div>
        <div v-rich="richFor(m)" class="msg__body" :data-message-id="m.id" />
        <div v-if="branchesOf(m.id).length" class="msg__branches">
          <button
            v-for="b in branchesOf(m.id)"
            :key="b.id"
            class="branch-chip"
            :data-fork="b.id"
            :title="`Open branch: ${b.fork!.quote}`"
          >
            <span aria-hidden="true">↳</span>
            <span class="branch-chip__title">{{ b.title }}</span>
            <span class="branch-chip__count">{{ questions(b) }}</span>
            <span v-if="chats.children(b.id).length" class="branch-chip__count" title="Sub-branches">
              +{{ chats.descendants(b.id).length }}
            </span>
          </button>
        </div>
      </div>

      <p v-if="messages.length && !chat.fork && branches.length === 0 && status === 'ready'" class="muted small tip">
        Tip: select any part of a message to branch off from it.
      </p>

      <div v-if="orphanBranches.length" class="msg__branches">
        <span class="muted small">Branches from a message that was replaced:</span>
        <button v-for="b in orphanBranches" :key="b.id" class="branch-chip" :data-fork="b.id">
          <span aria-hidden="true">↳</span><span class="branch-chip__title">{{ b.title }}</span>
        </button>
      </div>

      <div v-if="status === 'submitted'" class="msg msg--assistant">
        <div class="msg__role">Assistant</div>
        <div class="msg__body typing"><span /><span /><span /></div>
      </div>

      <div v-if="error" class="error">
        Something went wrong: {{ error.message }}
        <button class="link-btn" @click="regenerate()">Retry</button>
      </div>

      <button
        v-if="bubble"
        class="fork-bubble"
        :style="{ left: `${bubble.x}px`, top: `${bubble.y}px` }"
        @mousedown.prevent
        @pointerup.stop
        @click.stop="branchFromSelection"
      >
        ↳ Branch from here
      </button>
    </div>

    <form class="composer" @submit.prevent="submit">
      <textarea
        ref="inputEl"
        v-model="input"
        rows="2"
        :placeholder="chat.fork ? 'Ask about this passage… (Enter to send)' : 'Ask a question… (Enter to send, Shift+Enter for a new line)'"
        @keydown="onKeydown"
      />
      <button v-if="busy" type="button" class="btn" @click="stop()">Stop</button>
      <button v-else type="submit" class="btn btn--primary" :disabled="!input.trim()">Send</button>
    </form>
  </section>
</template>
