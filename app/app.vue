<script setup lang="ts">
import { getPagesText, loadPdf, type PDFDocumentProxy } from '~/utils/pdf'
import { pdfStore } from '~/utils/storage'
import type { PdfMark } from '~~/shared/types'
import { bundleDocId, type ChatScope } from '~/composables/useBundles'

const doc = shallowRef<PDFDocumentProxy | null>(null)
const docId = ref<string | null>(null)
const docName = ref('')
const loading = ref(false)
const loadError = ref('')
const selectedPages = ref<number[]>([])
const fileInput = ref<HTMLInputElement>()
const dragging = ref(false)

const chats = useChats()
const bundles = useBundles()

// The chats on the left belong to the bundle of the selected note if there is
// one, otherwise to the open PDF.
const note = computed(() => bundles.selected.value)
const scopeId = computed(() => (note.value ? bundleDocId(note.value.bundle.id) : docId.value))
const scope = computed<ChatScope | null>(() =>
  note.value
    ? { kind: 'bundle', name: note.value.bundle.name }
    : doc.value
      ? { kind: 'pdf', name: docName.value }
      : null,
)
const scopeName = computed(() => scope.value?.name ?? '')
const docChats = computed(() => chats.forDoc(docId.value))
const scopeChats = computed(() => (scopeId.value ? chats.forDoc(scopeId.value) : []))
const activeChat = computed(() =>
  chats.active.value && scopeId.value && chats.active.value.docId === scopeId.value
    ? chats.active.value
    : null,
)

// Picking a note (or a different bundle) jumps to that bundle's latest chat.
watch(scopeId, (id, prev) => {
  if (id === prev || (chats.active.value && chats.active.value.docId === id)) return
  chats.activeId.value = id ? (chats.forDoc(id)[0]?.id ?? null) : null
})

function showPdf() {
  bundles.selectedPath.value = null
}

async function openPdf(name: string, data: ArrayBuffer, persist = true) {
  loading.value = true
  loadError.value = ''
  try {
    const pdf = await loadPdf(data)
    doc.value?.loadingTask.destroy()
    doc.value = pdf
    selectedPages.value = []
    docName.value = name
    // Same file name + size => same chat history.
    docId.value = `${name}:${data.byteLength}`
    bundles.selectedPath.value = null
    chats.activeId.value = docChats.value[0]?.id ?? null
    if (persist) await pdfStore.save({ id: docId.value, name, data })
  } catch (e) {
    loadError.value = `Could not open "${name}": ${(e as Error).message}`
  } finally {
    loading.value = false
  }
}

async function onFile(file: File | undefined) {
  if (!file) return
  if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
    loadError.value = 'Please choose a PDF file.'
    return
  }
  await openPdf(file.name, await file.arrayBuffer())
}

async function openSample() {
  const res = await fetch('/sample.pdf')
  await openPdf('sample.pdf', await res.arrayBuffer())
}

function onDrop(e: DragEvent) {
  dragging.value = false
  onFile(e.dataTransfer?.files[0])
}

onMounted(async () => {
  const saved = await pdfStore.load().catch(() => undefined)
  if (saved) await openPdf(saved.name, saved.data, false)
})

function togglePage(n: number) {
  const set = new Set(selectedPages.value)
  if (set.has(n)) set.delete(n)
  else set.add(n)
  selectedPages.value = [...set].sort((a, b) => a - b)
}

// ---- Starting threads ----
const preparing = ref(false)

async function askAboutPages() {
  if (!doc.value || !docId.value || selectedPages.value.length === 0) return
  preparing.value = true
  try {
    const pages = [...selectedPages.value]
    const text = await getPagesText(doc.value, pages)
    chats.create(docId.value, { kind: 'pages', pages, text })
    selectedPages.value = []
  } finally {
    preparing.value = false
  }
}

function askAboutSelection(sel: { page: number; text: string; start?: number; end?: number }) {
  if (!docId.value) return
  chats.create(docId.value, { kind: 'selection', ...sel })
}

// Passages in the PDF that have a thread, highlighted as links to it.
const activeRootId = computed(() => chats.rootOf(activeChat.value?.id ?? null)?.id ?? null)
const pdfMarks = computed<PdfMark[]>(() =>
  docChats.value.flatMap((c) =>
    c.context.kind === 'selection'
      ? [{
          threadId: c.id,
          page: c.context.page,
          text: c.context.text,
          start: c.context.start,
          end: c.context.end,
          title: c.title,
          active: c.id === activeRootId.value,
        }]
      : [],
  ),
)

function newDocChat() {
  if (docId.value) chats.create(docId.value, { kind: 'document' })
}

function newNoteChat() {
  const n = note.value
  if (n) chats.create(bundleDocId(n.bundle.id), { kind: 'note', path: n.note.path, text: n.note.text })
}

function newChat() {
  if (note.value) newNoteChat()
  else newDocChat()
}

function removeChat(id: string) {
  const n = chats.descendants(id).length
  const extra = n ? ` and its ${n} branch${n > 1 ? 'es' : ''}` : ''
  if (confirm(`Delete this chat${extra}? This cannot be undone.`)) chats.remove(id)
}
</script>

<template>
  <div class="layout">
    <ChatSidebar
      :chats="scopeChats"
      :active-id="activeRootId"
      :scope="scope"
      @select="chats.activeId.value = $event"
      @remove="removeChat"
      @new-chat="newChat"
    />

    <main class="center">
      <ChatThread v-if="activeChat" :key="activeChat.id" :chat="activeChat" :doc-name="scopeName" />
      <div v-else-if="note" class="center__empty">
        <h1>Ask the bundle</h1>
        <p class="muted">Chats about <strong>{{ note.bundle.name }}</strong> are listed on the left.</p>
        <button class="btn" @click="newNoteChat">Ask about this note</button>
      </div>
      <div v-else class="center__empty">
        <h1>Ask the PDF</h1>
        <ol class="muted">
          <li>Open a PDF on the right.</li>
          <li>Select some text and click <strong>Ask about selection</strong>, or tick pages and click <strong>Ask about pages</strong>.</li>
          <li>Your thread opens here; every thread is listed on the left.</li>
        </ol>
        <button v-if="doc" class="btn" @click="newDocChat">Ask about the whole document</button>
      </div>
    </main>

    <section v-if="note" class="right">
      <header class="right__bar">
        <div class="right__name" :title="`${note.bundle.name}/${note.note.path}`">
          <span class="muted">{{ note.bundle.name }} /</span> {{ note.note.path }}
        </div>
        <button class="btn btn--small" @click="newNoteChat">Ask about note</button>
        <button class="btn btn--small" @click="showPdf">{{ doc ? 'Back to PDF' : 'Open PDF' }}</button>
      </header>
      <MarkdownEditor
        :key="`${note.bundle.id}/${note.note.path}`"
        class="note"
        :markdown="note.note.text"
        @change="bundles.updateNote(note.bundle.id, note.note.path, $event)"
      />
    </section>

    <section
      v-else
      class="right"
      :class="{ 'is-dragging': dragging }"
      @dragover.prevent="dragging = true"
      @dragleave.self="dragging = false"
      @drop.prevent="onDrop"
    >
      <header class="right__bar">
        <div class="right__name" :title="docName">{{ docName || 'No PDF open' }}</div>
        <button
          v-if="selectedPages.length"
          class="btn btn--primary btn--small"
          :disabled="preparing"
          @click="askAboutPages"
        >
          {{ preparing ? 'Reading…' : `Ask about ${selectedPages.length} page${selectedPages.length > 1 ? 's' : ''}` }}
        </button>
        <button v-if="selectedPages.length" class="btn btn--small" @click="selectedPages = []">Clear</button>
        <button class="btn btn--small" @click="fileInput?.click()">Open PDF</button>
        <input
          ref="fileInput"
          type="file"
          accept="application/pdf,.pdf"
          hidden
          @change="onFile(($event.target as HTMLInputElement).files?.[0]); ($event.target as HTMLInputElement).value = ''"
        />
      </header>

      <p v-if="loadError" class="error pad">{{ loadError }}</p>

      <PdfViewer
        v-if="doc"
        :selected-pages="selectedPages"
        :doc="doc"
        :marks="pdfMarks"
        @toggle-page="togglePage"
        @open-thread="chats.activeId.value = $event"
        @ask-selection="askAboutSelection"
      />
      <div v-else class="right__empty">
        <p v-if="loading" class="muted">Opening…</p>
        <template v-else>
          <p>Drop a PDF here, or</p>
          <button class="btn btn--primary" @click="fileInput?.click()">Choose a PDF</button>
          <button class="link-btn" @click="openSample">or open the sample PDF</button>
        </template>
      </div>
    </section>
  </div>
</template>
