<script setup lang="ts">
// The wiki workspace (F2.10): page tree, a view of the selected file, and the
// agent panel, which adds sources by URL (F3) or PDF (F4). Pasted-text
// sources (F5) and wiki pages (`wiki/**`, `index.md`, `SCHEMA.md`) open
// editable and save themselves as the owner types; **New
// page** is on the Sources folder's context menu and the panel's Text tab.
// F8 replaces the viewer with the full reader. F6: the panel shows the agent
// run (run card), the reader a banner while it holds the wiki and drafts of
// the pages it's writing, and text sources get **Send to agent**.
import { ArrowLeftIcon, BookOpenIcon, BotIcon, CodeIcon, EllipsisIcon, ExternalLinkIcon, PencilIcon, PlusIcon, SparklesIcon, SquareIcon, TrashIcon } from '@lucide/vue'
import { FileTree } from '@/components/ai-elements/file-tree'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { SourceSummary, WikiSummary } from '~~/shared/types'
import type { TreeNode } from '~/composables/useBundles'
import type { TextSourceSaver } from '~/composables/useTextSourceSave'
import type { PageSaver } from '~/composables/usePageSave'

const route = useRoute()
const router = useRouter()
const { wikis, templateName, loadTemplates } = useWikis()

const wiki = ref<WikiSummary | null>(null)
const notFound = ref(false)
const loadError = ref('')
const paths = ref<string[]>([])
const expanded = ref(new Set(['wiki', 'raw']))
const file = ref<{ path: string; content: string; hash?: string; editable?: boolean } | null>(null)
const fileError = ref('')
const renaming = ref(false)
const deleteOpen = ref(false)
const addSheetOpen = ref(false)
const lastAdded = ref<SourceSummary | null>(null)

const wikiId = computed(() => wiki.value?.id)
const {
  sources,
  progress: addProgress,
  uploadProgress,
  busy: adding,
  refresh: refreshSources,
  add: addSource,
  uploadPdf,
  cancel: cancelAdd,
  createText,
  removeText,
  patch: patchSource,
} = useSources(wikiId)
const panelAdd = ref<{ addPdf(file: File): void } | null>(null)

// ---- F6: agent runs ----
const { shownId: shownRunId, refresh: refreshRuns, show: showRun, start: startRun } = useAgentRuns(wikiId)
const runState = useAgentRun(wikiId, shownRunId)
/** A run holds the wiki's lease: adding and editing wait for it (S.13). */
const agentBusy = computed(() => runState.status.value === 'running')
const runSheetOpen = ref(false)
const sendError = ref('')
const sending = ref(false)
/** The page that changed under the reader when a run ended, if it wasn't reloaded at once. */
const pageUpdated = ref(false)
/** F6.19: a page of the running run's copy, open in the reader instead of the live file. */
const draftPath = ref<string | null>(null)
const draftView = useDraftPage(wikiId, runState, draftPath)
const panelDrop = ref(false)
const pdfOpen = ref(false)
const pdfPage = ref(1)

const renameInput = ref<{ focus(): void }>()

/** The menu would return focus to its trigger; send it to the rename field instead. */
function focusRename(e: Event) {
  if (!renaming.value) return
  e.preventDefault()
  nextTick(() => renameInput.value?.focus())
}

runState.onEvent((e) => {
  if (e.type === 'run.status') refreshSources().catch(() => {})
  if (e.type === 'run.ended') void onRunEnded(e.data.files ?? [])
})

async function refreshTree() {
  if (!wiki.value) return
  const tree = await $fetch<{ paths: string[] }>(`/api/wikis/${wiki.value.id}/tree`).catch(() => null)
  if (tree) paths.value = tree.paths
}

/** The run's pages are live: refresh the tree and sources, and the open page if the run changed it. */
async function onRunEnded(files: { path: string; op: string }[]) {
  await Promise.all([refreshTree(), refreshSources().catch(() => {}), refreshRuns().catch(() => {})])
  const open = selected.value
  if (!open || draftPath.value) return
  const hit = files.find((f) => f.path === open)
  if (!hit) return
  if (hit.op === 'delete') return
  // Unsaved edits to this page: keep them; their save will report the conflict.
  if (pageEdit.value?.path === open && pageEdit.value.saver.dirty()) return
  if ((readerEl.value?.scrollTop ?? 0) > 40) pageUpdated.value = true
  else await loadFile(fileKey.value)
}

function reloadPage() {
  pageUpdated.value = false
  void loadFile(fileKey.value)
}

/** The draft became the live page (the run applied it): show that. */
watch(
  () => draftView.state.value,
  async (st) => {
    if (st !== 'live' || !draftPath.value) return
    const p = draftPath.value
    await refreshTree()
    draftPath.value = null
    select(p)
  },
)

function openDraft(path: string) {
  draftPath.value = path
  runSheetOpen.value = false
}

function openRunPage(path: string) {
  draftPath.value = null
  runSheetOpen.value = false
  select(path)
}

/** **Send to agent** on a text source (F6.14): save what's pending first, so the run reads what's on screen. */
async function sendToAgent() {
  const a = active.value
  if (!a || sending.value) return
  sending.value = true
  sendError.value = ''
  try {
    await a.saver.flush()
    if (a.saver.dirty()) throw { message: 'Your latest edits aren’t saved yet. Try again in a moment.' }
    await startRun(a.source.id, a.saver.instruction.value || undefined)
    await refreshSources().catch(() => {})
  } catch (e) {
    sendError.value = (e as { message?: string }).message ?? 'Couldn’t start the agent.'
  } finally {
    sending.value = false
  }
}

const slug = computed(() => String(route.params.slug))
const selected = computed(() => (typeof route.query.file === 'string' ? route.query.file : null))

useHead(() => ({ title: wiki.value ? `${wiki.value.name} · LLM Wiki` : 'LLM Wiki' }))

async function load() {
  notFound.value = false
  loadError.value = ''
  try {
    const res = await $fetch<{ wiki: WikiSummary; redirected: boolean }>(`/api/wikis/by-slug/${encodeURIComponent(slug.value)}`)
    if (res.redirected) {
      await router.replace({ path: `/w/${res.wiki.slug}`, query: route.query })
      return
    }
    const tree = await $fetch<{ paths: string[] }>(`/api/wikis/${res.wiki.id}/tree`)
    // Set together, so the file watcher below sees a wiki and its tree at once.
    paths.value = tree.paths
    wiki.value = res.wiki
    lastAdded.value = null
    draftPath.value = null
    refreshSources().catch(() => {})
    if (!selected.value || !paths.value.includes(selected.value)) {
      const first = paths.value.includes('wiki/welcome.md') ? 'wiki/welcome.md' : paths.value.find((p) => p.endsWith('.md'))
      if (first) await router.replace({ query: { ...route.query, file: first } })
    }
  } catch (e) {
    if (apiErrorCode(e) === 'not_found') notFound.value = true
    else loadError.value = apiErrorMessage(e, 'Could not open this wiki.')
  }
}

watch(slug, load, { immediate: true })
onMounted(() => loadTemplates().catch(() => {}))

// Keep the header in step with a rename done from here.
watch(wikis, (list) => {
  const fresh = wiki.value && list.find((w) => w.id === wiki.value!.id)
  if (fresh) wiki.value = fresh
})

/** The file to show: only a path that is in this wiki's tree. */
const fileKey = computed(() =>
  wiki.value && selected.value && paths.value.includes(selected.value) ? `${wiki.value.id}\n${selected.value}` : null,
)

async function loadFile(key: string | null) {
  file.value = null
  fileError.value = ''
  if (!key) return
  const [id, path] = key.split('\n') as [string, string]
  try {
    const res = await $fetch<{ path: string; content: string; hash: string; editable: boolean }>(`/api/wikis/${id}/file`, { query: { path } })
    if (fileKey.value === key) file.value = res
  } catch (e) {
    if (fileKey.value === key) fileError.value = apiErrorMessage(e, 'Could not open this file.')
  }
}

watch(fileKey, loadFile, { immediate: true })

/** Source titles by path, from the API (falls back to file names). */
const sourceTitles = computed(() => new Map(sources.value.map((s) => [s.path, s.title])))

/**
 * Folders first (`wiki`, then Sources), then files; dotfiles hidden but their
 * folders kept. `raw/` shows as **Sources**: its markdown files by title,
 * newest first, without the manifest.
 */
const tree = computed<TreeNode[]>(() => {
  const root: TreeNode = { name: '', path: '', children: [] }
  const rawFiles = paths.value.filter((p) => /^raw\/[^/]+\.md$/.test(p))
  const created = new Map(sources.value.map((s) => [s.path, s.createdAt]))
  const kinds = new Map(sources.value.map((s) => [s.path, s.kind]))
  const ingests = new Map(sources.value.map((s) => [s.path, s.ingest]))
  // Always there, even before the first source, so it can be right-clicked (F5.9).
  {
    root.children!.push({
      name: 'Sources',
      path: 'raw',
      children: rawFiles
        .map((p) => ({ name: sourceTitles.value.get(p) ?? p.slice(4, -3), path: p, kind: kinds.get(p), ingest: ingests.get(p) }))
        .sort((a, b) => (created.get(b.path) ?? '').localeCompare(created.get(a.path) ?? '') || a.name.localeCompare(b.name)),
    })
  }
  for (const p of paths.value) {
    if (p.startsWith('raw/')) continue
    const parts = p.split('/')
    let node = root
    parts.forEach((part, i) => {
      const path = parts.slice(0, i + 1).join('/')
      if (i === parts.length - 1) {
        if (!part.startsWith('.')) node.children!.push({ name: part, path })
        return
      }
      let next = node.children!.find((c) => c.path === path && c.children)
      if (!next) {
        next = { name: part, path, children: [] }
        node.children!.push(next)
      }
      node = next
    })
  }
  const rank = (n: TreeNode) => (n.children ? (n.name === 'wiki' ? 0 : 1) : 2)
  const sort = (n: TreeNode) => {
    if (n.path === 'raw') return // already newest first
    n.children?.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    n.children?.forEach(sort)
  }
  sort(root)
  return root.children!
})

/** The draft open in the reader (F6.19), split like a live page. */
const draft = computed(() => {
  const d = draftView.page.value
  if (!draftPath.value) return null
  const content = d?.markdown ?? ''
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(content)
  const props = m
    ? m[1]!
        .split(/\r?\n/)
        .map((line) => /^([\w-]+):\s*(.*)$/.exec(line))
        .filter((x): x is RegExpExecArray => !!x)
        .map((x) => [x[1]!, unquote(x[2]!)] as [string, string])
    : []
  return { path: draftPath.value, op: d?.op ?? null, updatedAt: d?.updatedAt ?? null, props, body: m ? content.slice(m[0].length) : content }
})

/** The source open in the reader, if any (for its ingest chip). */
const openSourceRow = computed(() => (file.value?.path.startsWith('raw/') ? (sources.value.find((x) => x.path === file.value!.path) ?? null) : null))

/** Splits YAML front matter off the top of a page; shown as properties, not markdown. */
const page = computed(() => {
  const content = file.value?.content ?? ''
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(content)
  if (!m) return { props: [] as [string, string][], body: content }
  const props = m[1]!
    .split(/\r?\n/)
    .map((line) => /^([\w-]+):\s*(.*)$/.exec(line))
    .filter((x): x is RegExpExecArray => !!x)
    .map((x) => [x[1]!, unquote(x[2]!)] as [string, string])
  let body = content.slice(m[0].length)
  // Source images live in the blob store, not the repo (F3.10).
  if (file.value?.path.startsWith('raw/') && wiki.value) {
    const base = `/api/wikis/${wiki.value.id}/blobs/`
    body = body.replace(/\]\(assets\/([0-9a-f]{64}\.(?:png|jpg|gif|webp|avif))\)/g, `](${base}$1)`)
  }
  return { props, body }
})

/** Front-matter strings are JSON-quoted by the ingest pipeline. */
function unquote(v: string) {
  if (!v.startsWith('"')) return v
  try {
    return String(JSON.parse(v))
  } catch {
    return v
  }
}

const dateOf = (iso: string | undefined) => {
  const d = iso ? new Date(iso) : null
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString(undefined, { dateStyle: 'medium' }) : ''
}

/** For a PDF source (F4.13): file name, pages, author, when it was added, and its original. */
const pdfHeader = computed(() => {
  if (!file.value?.path.startsWith('raw/')) return null
  const props = Object.fromEntries(page.value.props)
  if (props.kind !== 'pdf') return null
  const source = sources.value.find((s) => s.path === file.value!.path)
  return {
    filename: props.filename ?? '',
    pages: props.pages ? Number(props.pages).toLocaleString() : '',
    author: props.author ?? '',
    added: dateOf(props.added_at),
    words: props.word_count ? Number(props.word_count).toLocaleString() : '',
    original: source?.original ?? null,
    title: props.title ?? source?.title ?? '',
  }
})

/** The page being read, for "Open PDF": the last marker at or above the top of the note's visible area. */
function currentPdfPage(reader: HTMLElement | null) {
  const markers = [...(reader?.querySelectorAll<HTMLElement>('p.page-marker') ?? [])]
  // The note scrolls inside the reader; its top edge is where reading happens.
  const box = reader?.querySelector<HTMLElement>('.md-editor') ?? reader
  const top = (box?.getBoundingClientRect().top ?? 0) + 40
  let n = 1
  for (const m of markers) {
    if (m.getBoundingClientRect().top <= top) n = Number(m.dataset.page) || n
    else break
  }
  return n
}
const readerEl = ref<HTMLElement | null>(null)

function openPdf() {
  pdfPage.value = currentPdfPage(readerEl.value)
  pdfOpen.value = true
}

/** Dropping a PDF anywhere on the agent panel adds it (F4.12). */
function onPanelDrop(e: DragEvent) {
  panelDrop.value = false
  const f = e.dataTransfer?.files?.[0]
  if (f) panelAdd.value?.addPdf(f)
}

/** For a web source: where it came from, when, and how long (F3.12). */
const sourceHeader = computed(() => {
  if (!file.value?.path.startsWith('raw/')) return null
  const props = Object.fromEntries(page.value.props)
  if (!props.url || props.kind === 'pdf') return null
  const fetched = props.fetched_at ? new Date(props.fetched_at) : null
  return {
    url: props.url,
    host: (() => {
      try {
        return new URL(props.url).hostname
      } catch {
        return props.url
      }
    })(),
    fetched: fetched && !Number.isNaN(fetched.getTime()) ? fetched.toLocaleDateString(undefined, { dateStyle: 'medium' }) : '',
    words: props.word_count ? Number(props.word_count).toLocaleString() : '',
  }
})

/** For a pasted-text source (F5.13): when it was added, and its length as it is now. */
const textHeader = computed(() => {
  if (!file.value?.path.startsWith('raw/')) return null
  const props = Object.fromEntries(page.value.props)
  if (props.kind !== 'text') return null
  const words = active.value?.source.path === file.value.path ? active.value.saver.wordCount.value : Number(props.word_count) || 0
  return { added: dateOf(props.added_at), words: words.toLocaleString() }
})

// ---- Pasted-text sources (F5): edited in place, saved as the owner types ----

/** The text source open in the editor, and the save loop that writes it to disk. */
const active = shallowRef<{ source: SourceSummary; saver: TextSourceSaver } | null>(null)
const editor = ref<{ setMarkdown(md: string): void; hasFocus(): boolean; focus(): void; getMarkdown(): string | null } | null>(null)
/** The page just made with **New page**: its editor takes the cursor. */
const autofocusPath = ref<string | null>(null)
const creating = ref(false)
const treeError = ref('')
const deleting = ref<SourceSummary | null>(null)
const showInstruction = ref(false)

const openTextSource = computed(() => {
  const path = file.value?.path
  return (path && sources.value.find((s) => s.path === path && s.kind === 'text')) || null
})
// ---- Wiki pages, index.md and SCHEMA.md: edited in place by the owner too ----

/** The wiki page open in the editor (not a source), and its save loop. */
const pageEdit = shallowRef<{ path: string; saver: PageSaver } | null>(null)
/** Whichever save loop the open file has. */
const saver = computed<TextSourceSaver | PageSaver | null>(() => active.value?.saver ?? pageEdit.value?.saver ?? null)

const saveState = computed(() => saver.value?.state.value ?? null)
/** Editable unless an agent run holds the wiki (F6: read-only while it runs) or the page is gone; a change remounts the editor with the unsaved text. */
const editable = computed(() => !!saver.value && !agentBusy.value && saveState.value !== 'blocked' && saveState.value !== 'deleted')

// ---- Raw markdown view: the open file's markdown in a plain text area ----

/** Shows the markdown source instead of the rendered editor (stays on across files). */
const rawMode = ref(false)
const rawText = ref('')

/** What the text area shows: the save loop's text, or the file's body when it can't be edited. */
function syncRawText() {
  rawText.value = saver.value ? saver.value.current() : page.value.body
}

function toggleRaw() {
  if (!rawMode.value) {
    saver.value?.detach()
    syncRawText()
  }
  rawMode.value = !rawMode.value
}

function onRawInput(e: Event) {
  rawText.value = (e.target as HTMLTextAreaElement).value
  saver.value?.change(rawText.value)
}

// A new file (or its save loop) while the raw view is on: show its text.
watch([saver, () => file.value?.path], () => {
  if (rawMode.value) syncRawText()
})

function startPageEditing(f: { path: string; hash: string }) {
  const s = usePageSave({
    wikiId: wiki.value!.id,
    path: f.path,
    initialMarkdown: page.value.body,
    hash: f.hash,
    onSaved(md, hash) {
      if (file.value?.path !== f.path) return
      const fm = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(file.value.content)?.[0] ?? ''
      file.value = { ...file.value, content: fm + md, hash }
    },
  })
  pageEdit.value = { path: f.path, saver: s }
}

async function leavePage(entry: { saver: PageSaver }) {
  await entry.saver.flush().catch(() => {})
  entry.saver.stop()
}

watch(
  () => (file.value?.editable && file.value.hash ? file.value.path : null),
  (path) => {
    const prev = pageEdit.value
    if (prev && prev.path === path) return
    if (prev) {
      pageEdit.value = null
      void leavePage(prev)
    }
    if (path && file.value?.hash) startPageEditing({ path, hash: file.value.hash })
  },
)

const saveLabel = computed(() => {
  const s = saver.value
  if (!s) return ''
  const a = active.value
  const words = a ? ` · ${a.saver.wordCount.value.toLocaleString()} ${a.saver.wordCount.value === 1 ? 'word' : 'words'}` : ''
  switch (saveState.value) {
    // Edits waiting out the debounce aren't being saved yet: the label stays put while typing.
    case 'saved':
    case 'pending':
      return `Saved${words}`
    // Only while a request is in flight.
    case 'saving':
      return `Saving…${words}`
    case 'retrying':
      return `Waiting to save${words}`
    case 'blocked':
      return 'Waiting for the agent'
    case 'conflict':
      return 'Not saved'
    case 'too_large':
      return 'Not saved: over 1 MB'
    case 'deleted':
      return 'Deleted'
    default:
      return `Not saved: ${s.message.value}`
  }
})
/** Said by screen readers: only when something is wrong, not on every save. */
const saveAlert = computed(() => (saveState.value && ['conflict', 'too_large', 'deleted', 'error', 'blocked'].includes(saveState.value) ? saveLabel.value : ''))

function startEditing(source: SourceSummary) {
  const saver = useTextSourceSave({
    wikiId: wiki.value!.id,
    source,
    initialMarkdown: page.value.body,
    onSaved(r, md) {
      patchSource(source.id, { title: r.title, wordCount: r.wordCount, revision: r.revision, updatedAt: r.savedAt })
      const body = r.cleaned ?? md
      if (file.value?.path === source.path) file.value = { path: source.path, content: r.frontMatter + body }
      // The server's cleanup changed the text: show it, but never under the cursor.
      if (r.cleaned && !saver.dirty() && active.value?.saver === saver && !editor.value?.hasFocus()) editor.value?.setMarkdown(r.cleaned)
    },
  })
  showInstruction.value = !!source.instruction
  active.value = { source, saver }
}

/** Leaving a text source: send what's pending, and drop the page if it was never written in. */
async function leaveTextSource(entry: { source: SourceSummary; saver: TextSourceSaver }) {
  await entry.saver.flush().catch(() => {})
  entry.saver.stop()
  if (!entry.saver.isEmpty()) return
  try {
    await removeText(entry.source.id, { auto: true })
    paths.value = paths.value.filter((p) => p !== entry.source.path)
  } catch {
    // It has text after all, or the wiki is busy: keep it.
  }
}

watch(
  () => openTextSource.value?.id,
  (id) => {
    const prev = active.value
    if (prev && prev.source.id === id) return
    if (prev) {
      active.value = null
      void leaveTextSource(prev)
    }
    if (id && file.value) startEditing(openTextSource.value!)
  },
)

function onEditorChange(md: string) {
  saver.value?.change(md)
}

/** Every keystroke: the save loop's timers start now and it reads the editor's text when it saves. */
function onEditorEdit() {
  const ed = editor.value
  saver.value?.edit(() => ed?.getMarkdown() ?? null)
}

/** Conflict → **Reload**: drop this tab's unsaved text and open the file as it is on disk. */
async function reloadText() {
  const a = active.value
  const p = pageEdit.value
  if (!a && !p) return
  a?.saver.stop()
  p?.saver.stop()
  active.value = null
  pageEdit.value = null
  if (a) await refreshSources().catch(() => {})
  await loadFile(fileKey.value)
}

async function newPage(instruction?: string) {
  if (creating.value || !wiki.value) return
  creating.value = true
  treeError.value = ''
  try {
    const source = await createText(instruction)
    const tree = await $fetch<{ paths: string[] }>(`/api/wikis/${wiki.value.id}/tree`).catch(() => null)
    paths.value = tree?.paths ?? [...paths.value, source.path]
    expanded.value = new Set([...expanded.value, 'raw'])
    autofocusPath.value = source.path
    addSheetOpen.value = false
    select(source.path)
  } catch (e) {
    treeError.value = (e as { message?: string }).message ?? 'Couldn’t create the page.'
  } finally {
    creating.value = false
  }
}

/** **Delete…** on a text source: asks first unless the page is empty. */
function askDelete(path: string) {
  const s = sources.value.find((x) => x.path === path && x.kind === 'text')
  if (!s) return
  const words = active.value?.source.id === s.id ? active.value.saver.wordCount.value : s.wordCount
  if (!words && s.title === 'Untitled') void deleteText(s)
  else deleting.value = s
}

async function deleteText(s: SourceSummary) {
  treeError.value = ''
  if (active.value?.source.id === s.id) {
    active.value.saver.stop()
    active.value = null
  }
  try {
    await removeText(s.id)
  } catch (e) {
    treeError.value = apiErrorMessage(e, 'Couldn’t delete the page.')
    return
  } finally {
    deleting.value = null
  }
  paths.value = paths.value.filter((p) => p !== s.path)
  if (selected.value === s.path) {
    const next = paths.value.includes('wiki/welcome.md') ? 'wiki/welcome.md' : paths.value.find((p) => p.endsWith('.md'))
    router.replace({ query: { ...route.query, file: next } })
  }
}

provide(TREE_ACTIONS, {
  newPage: () => void newPage(),
  open: (path) => select(path),
  deleteSource: askDelete,
  canCreate: () => !creating.value && !agentBusy.value,
})

function onBeforeUnload(e: BeforeUnloadEvent) {
  const s = saver.value
  if (!s) return
  const unsafe = s.dirty() || ['retrying', 'blocked', 'conflict', 'too_large', 'error'].includes(s.state.value)
  if (!unsafe) return
  s.flushOnUnload()
  e.preventDefault()
  e.returnValue = ''
}
function onVisibility() {
  if (document.visibilityState === 'hidden') void saver.value?.flush()
}
onMounted(() => {
  window.addEventListener('beforeunload', onBeforeUnload)
  document.addEventListener('visibilitychange', onVisibility)
})
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', onBeforeUnload)
  document.removeEventListener('visibilitychange', onVisibility)
  if (active.value) void leaveTextSource(active.value)
  if (pageEdit.value) void leavePage(pageEdit.value)
})
onBeforeRouteLeave(async () => {
  const a = active.value
  const p = pageEdit.value
  active.value = null
  pageEdit.value = null
  if (a) await leaveTextSource(a)
  if (p) await leavePage(p)
})

async function onSourceAdded(source: SourceSummary) {
  lastAdded.value = source
  addSheetOpen.value = false
  // F6: the ingest enqueued a run with the source; the run card takes over from the source card.
  if (source.ingest?.runId) showRun(source.ingest.runId)
  refreshRuns().catch(() => {})
  if (!wiki.value) return
  const tree = await $fetch<{ paths: string[] }>(`/api/wikis/${wiki.value.id}/tree`).catch(() => null)
  if (tree) paths.value = tree.paths
  expanded.value = new Set([...expanded.value, 'raw'])
  select(source.path)
}

function openSource(path: string) {
  addSheetOpen.value = false
  select(path)
}

function select(path: string) {
  draftPath.value = null
  pageUpdated.value = false
  if (paths.value.includes(path)) router.replace({ query: { ...route.query, file: path } })
}

function onRenamed(newSlug?: string) {
  renaming.value = false
  if (newSlug && newSlug !== slug.value) router.replace({ path: `/w/${newSlug}`, query: route.query })
}
</script>

<template>
  <div class="min-h-svh bg-background text-foreground" :class="{ workspace: wiki && !notFound && !loadError }">
    <div v-if="notFound" class="mx-auto mt-24 flex max-w-md flex-col items-center gap-3 px-4 text-center">
      <h1 class="text-xl font-semibold">Wiki not found</h1>
      <p class="text-sm text-muted-foreground">It may have been renamed or deleted.</p>
      <Button as-child variant="outline"><NuxtLink to="/">Back to your wikis</NuxtLink></Button>
    </div>

    <p v-else-if="loadError" role="alert" class="p-4 text-sm text-destructive">{{ loadError }}</p>

    <template v-else-if="wiki">
      <aside class="workspace__tree" aria-label="Pages">
        <header class="flex items-center gap-1 border-b px-2 py-2">
          <Button variant="ghost" size="icon-sm" as-child>
            <NuxtLink to="/" aria-label="All wikis"><ArrowLeftIcon /></NuxtLink>
          </Button>
          <WikiRenameInput ref="renameInput" v-if="renaming" class="flex-1" :wiki="wiki" @done="onRenamed" />
          <div v-else class="min-w-0 flex-1">
            <h1 class="truncate text-sm font-semibold" :title="wiki.name">{{ wiki.name }}</h1>
            <p class="truncate text-xs text-muted-foreground">{{ templateName(wiki.template) }}</p>
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger as-child>
              <Button variant="ghost" size="icon-sm" aria-label="Wiki actions"><EllipsisIcon /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" class="w-40" @close-auto-focus="focusRename">
              <DropdownMenuItem @select="renaming = true"><PencilIcon class="size-4" /> Rename</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" @select="deleteOpen = true">
                <TrashIcon class="size-4" /> Delete…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </header>
        <FileTree
          :selected-path="selected ?? undefined"
          :expanded="expanded"
          class="workspace__filetree"
          @update:selected-path="select"
          @expanded-change="expanded = $event"
        >
          <WikiTreeNode v-for="n in tree" :key="n.path" :node="n" :selected="selected" />
        </FileTree>
        <p v-if="treeError" role="alert" class="border-t px-3 py-2 text-xs text-destructive">{{ treeError }}</p>
        <AccountMenu />
      </aside>

      <main ref="readerEl" class="workspace__reader">
        <!-- Narrow screens hide the agent panel: a compact run bar instead (F6.15). -->
        <div v-if="runState.active.value" class="workspace__runbar">
          <BotIcon class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span class="min-w-0 flex-1 truncate text-xs">
            {{ runState.status.value === 'queued' ? 'The agent is waiting to start' : runState.steps.value.at(-1)?.label ?? 'The agent is starting' }}
          </span>
          <Button size="sm" variant="ghost" @click="runSheetOpen = true">Details</Button>
          <Button size="sm" variant="outline" @click="runState.cancel()"><SquareIcon /> Stop<span class="sr-only"> the agent run</span></Button>
        </div>
        <header v-if="draft" class="workspace__bar">
          <span class="truncate font-mono text-xs text-muted-foreground">{{ draft.path }}</span>
          <span class="ml-auto shrink-0 text-xs text-muted-foreground">Draft · read-only</span>
          <Button size="sm" variant="ghost" @click="draftPath = null">Close</Button>
        </header>
        <header v-else-if="selected" class="workspace__bar">
          <span class="truncate font-mono text-xs text-muted-foreground">{{ selected }}</span>
          <template v-if="saver">
            <span class="ml-auto shrink-0 text-xs text-muted-foreground" :class="{ 'text-destructive': saveAlert && saveState !== 'blocked' }">
              {{ saveLabel }}
            </span>
            <Button v-if="saveState === 'error' || saveState === 'too_large' || saveState === 'retrying'" size="sm" variant="ghost" @click="saver.retryNow()">
              Retry
            </Button>
          </template>
          <span v-else class="ml-auto shrink-0 text-xs text-muted-foreground">Read-only</span>
          <Button
            v-if="file"
            size="sm"
            :variant="rawMode ? 'secondary' : 'ghost'"
            :aria-pressed="rawMode"
            title="Show the raw markdown"
            @click="toggleRaw"
          >
            <CodeIcon /> Markdown
          </Button>
          <Button
            v-if="active && file"
            size="sm"
            variant="outline"
            :disabled="sending || runState.active.value || !active.saver.wordCount.value"
            :title="runState.active.value ? 'The agent is busy' : !active.saver.wordCount.value ? 'Write or paste something first' : undefined"
            @click="sendToAgent"
          >
            <SparklesIcon /> Send to agent
          </Button>
          <Button v-if="pdfHeader?.original && file" size="sm" variant="outline" @click="openPdf">
            <BookOpenIcon /> Open PDF
          </Button>
          <Button
            class="workspace__add-sheet"
            size="sm"
            variant="outline"
            :disabled="agentBusy"
            :title="agentBusy ? 'The agent is updating this wiki' : undefined"
            @click="addSheetOpen = true"
          >
            <PlusIcon /> Add source
          </Button>
        </header>
        <div v-if="agentBusy" class="workspace__banner" role="status">
          <span>The agent is updating this wiki. Adding sources and editing wait until it’s done.</span>
          <Button size="sm" variant="link" class="h-auto p-0 workspace__banner-sheet" @click="runSheetOpen = true">See the run</Button>
        </div>
        <div v-if="pageUpdated && !draft" class="workspace__notice" role="status">
          <span>This page was updated.</span>
          <Button size="sm" variant="outline" @click="reloadPage">Reload</Button>
        </div>
        <p v-if="sendError" role="alert" class="workspace__notice text-destructive">{{ sendError }}</p>

        <!-- F6.19: a draft from the run's copy, rendered exactly like a live page. -->
        <template v-if="draft">
          <div class="workspace__notice workspace__draft" role="status">
            <template v-if="draftView.state.value === 'discarded'">This draft was discarded: the run didn’t apply it.</template>
            <template v-else-if="draftView.state.value === 'missing'">The agent hasn’t written this page yet.</template>
            <template v-else-if="draft.op === 'delete'">The agent is deleting this page.</template>
            <template v-else>
              <strong>Draft:</strong> not saved to the wiki yet · {{ runState.status.value === 'running' ? 'the agent is still working' : 'waiting for the run to end' }}
            </template>
          </div>
          <template v-if="draftView.state.value === 'draft' && draft.op !== 'delete'">
            <dl v-if="draft.props.length" class="workspace__props">
              <template v-for="[k, v] in draft.props" :key="k">
                <dt>{{ k }}</dt>
                <dd>{{ v }}</dd>
              </template>
            </dl>
            <MarkdownEditor :key="`draft:${draft.path}:${draft.updatedAt}`" class="note" readonly :markdown="draft.body" />
          </template>
        </template>
        <template v-else>
        <p v-if="sourceHeader && file" class="workspace__source">
          <a :href="sourceHeader.url" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1 hover:underline">
            {{ sourceHeader.host }} <ExternalLinkIcon class="size-3" /><span class="sr-only">(opens in a new tab)</span>
          </a>
          <span v-if="sourceHeader.fetched"> · Fetched {{ sourceHeader.fetched }}</span>
          <span v-if="sourceHeader.words"> · {{ sourceHeader.words }} words</span>
          <span v-if="openSourceRow"> · <AgentIngestChip :ingest="openSourceRow.ingest" :kind="openSourceRow.kind" /></span>
        </p>
        <p class="sr-only" aria-live="polite">{{ saveAlert }}</p>
        <template v-if="active && file">
          <p class="workspace__source">
            <span class="font-medium text-foreground">Pasted text</span>
            <span v-if="textHeader?.added"> · Added {{ textHeader.added }}</span>
            <span v-if="textHeader"> · {{ textHeader.words }} words</span>
            <span v-if="openSourceRow"> · <AgentIngestChip :ingest="openSourceRow.ingest" :kind="openSourceRow.kind" /></span>
          </p>
          <div v-if="saveState === 'conflict'" role="alert" class="workspace__notice">
            <span>This page changed in another tab.</span>
            <Button size="sm" variant="outline" @click="reloadText">Reload</Button>
            <Button size="sm" variant="outline" @click="active.saver.overwrite()">Overwrite</Button>
          </div>
          <div v-else-if="saveState === 'blocked'" class="workspace__notice">
            The agent is reading this wiki; your edits will save when it’s done.
          </div>
          <div v-else-if="saveState === 'too_large'" role="alert" class="workspace__notice">
            This page is over 1 MB and isn’t being saved. Cut some text or split it into two pages.
          </div>
          <div v-else-if="active.saver.sameAs.value" class="workspace__notice">
            <span>The same text is already in <strong>{{ active.saver.sameAs.value.title }}</strong>.</span>
            <Button size="sm" variant="outline" @click="select(active.saver.sameAs.value.path)">Open</Button>
            <Button size="sm" variant="outline" @click="askDelete(active.source.path)">Delete this one</Button>
          </div>
          <div class="workspace__instruction">
            <button
              v-if="!showInstruction"
              type="button"
              class="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              @click="showInstruction = true"
            >
              <PlusIcon class="size-3" /> Add instruction
            </button>
            <template v-else>
              <label for="text-instruction" class="text-xs text-muted-foreground">Instruction for the agent (optional)</label>
              <textarea
                id="text-instruction"
                :value="active.saver.instruction.value"
                rows="2"
                maxlength="500"
                placeholder="e.g. only the pricing section matters"
                class="rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
                @input="active.saver.setInstruction(($event.target as HTMLTextAreaElement).value)"
              />
            </template>
          </div>
        </template>
        <template v-if="pageEdit && file && pageEdit.path === file.path">
          <div v-if="saveState === 'conflict'" role="alert" class="workspace__notice">
            <span>This page changed since you opened it.</span>
            <Button size="sm" variant="outline" @click="reloadText">Reload</Button>
            <Button size="sm" variant="outline" @click="pageEdit.saver.overwrite()">Overwrite</Button>
          </div>
          <div v-else-if="saveState === 'blocked'" class="workspace__notice">
            The agent is updating this wiki; your edits will save when it’s done.
          </div>
          <div v-else-if="saveState === 'too_large'" role="alert" class="workspace__notice">
            This page is over 1 MB and isn’t being saved. Cut some text or split it into two pages.
          </div>
        </template>
        <p v-if="pdfHeader && file" class="workspace__source">
          <span class="font-medium text-foreground">{{ pdfHeader.filename }}</span>
          <span v-if="pdfHeader.pages"> · {{ pdfHeader.pages }} pages</span>
          <span v-if="pdfHeader.author"> · {{ pdfHeader.author }}</span>
          <span v-if="pdfHeader.added"> · Added {{ pdfHeader.added }}</span>
          <span v-if="pdfHeader.words"> · {{ pdfHeader.words }} words</span>
          <span v-if="openSourceRow"> · <AgentIngestChip :ingest="openSourceRow.ingest" :kind="openSourceRow.kind" /></span>
        </p>
        <p v-if="fileError" role="alert" class="p-4 text-sm text-destructive">{{ fileError }}</p>
        <template v-else-if="file">
          <dl v-if="page.props.length && !active" class="workspace__props">
            <template v-for="[k, v] in page.props" :key="k">
              <dt>{{ k }}</dt>
              <dd>{{ v }}</dd>
            </template>
          </dl>
          <textarea
            v-if="rawMode"
            :value="rawText"
            :readonly="!editable"
            aria-label="Markdown"
            spellcheck="false"
            class="workspace__raw"
            @input="onRawInput"
          />
          <MarkdownEditor
            v-else-if="active && active.source.path === file.path"
            ref="editor"
            :key="`${wiki.id}:${file.path}:${editable ? 'edit' : 'read'}`"
            class="note"
            :readonly="!editable"
            :markdown="active.saver.current()"
            placeholder="Paste or type the text of your source."
            :autofocus="autofocusPath === file.path"
            @change="onEditorChange"
            @edit="onEditorEdit"
          />
          <MarkdownEditor
            v-else-if="pageEdit && pageEdit.path === file.path"
            ref="editor"
            :key="`${wiki.id}:${file.path}:${editable ? 'edit' : 'read'}`"
            class="note"
            :readonly="!editable"
            :markdown="pageEdit.saver.current()"
            @change="onEditorChange"
            @edit="onEditorEdit"
          />
          <MarkdownEditor v-else :key="`${wiki.id}:${file.path}`" class="note" readonly :markdown="page.body" />
        </template>
        </template>
      </main>

      <aside
        class="workspace__agent"
        :class="{ 'is-drop': panelDrop }"
        aria-label="Agent"
        @dragover.prevent="panelDrop = !adding"
        @dragleave.self="panelDrop = false"
        @drop.prevent="onPanelDrop"
      >
        <header class="workspace__bar"><span class="text-sm font-medium">Agent</span></header>
        <div class="flex flex-col gap-4 overflow-auto p-4">
          <p v-if="agentBusy" class="text-xs text-muted-foreground">The agent is updating this wiki.</p>
          <fieldset :disabled="agentBusy" class="contents">
          <AgentAddSource
            ref="panelAdd"
            :busy="adding"
            :progress="addProgress"
            :upload-progress="uploadProgress"
            :add="addSource"
            :upload-pdf="uploadPdf"
            :cancel="cancelAdd"
            autofocus
            @added="onSourceAdded"
            @open="openSource"
            @new-page="newPage"
          />
          </fieldset>
          <AgentRunCard
            v-if="shownRunId"
            :state="runState"
            @open-draft="openDraft"
            @open-page="openRunPage"
            @open-source="openSource"
            @retried="(r) => showRun(r.id)"
          />
          <AgentSourceCard v-else-if="lastAdded" :source="lastAdded" @open="openSource" />
        </div>
      </aside>
    </template>
  </div>

  <WikiDeleteDialog v-if="wiki" v-model:open="deleteOpen" :wiki="wiki" @deleted="navigateTo('/')" />

  <WikiSourcePdfDialog
    v-if="wiki && pdfHeader?.original"
    v-model:open="pdfOpen"
    :wiki-id="wiki.id"
    :original="pdfHeader.original"
    :title="pdfHeader.title"
    :page="pdfPage"
  />

  <Dialog :open="!!deleting" @update:open="(o) => !o && (deleting = null)">
    <DialogContent class="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>Delete “{{ deleting?.title }}”?</DialogTitle>
        <DialogDescription>Its text will be removed from this wiki.</DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button variant="outline" @click="deleting = null">Cancel</Button>
        <Button variant="destructive" @click="deleting && deleteText(deleting)">Delete</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>

  <Dialog v-if="wiki && shownRunId" v-model:open="runSheetOpen">
    <DialogContent class="max-h-[85svh] overflow-auto sm:max-w-md">
      <DialogHeader>
        <DialogTitle>Agent run</DialogTitle>
        <DialogDescription>What the agent is doing with this source.</DialogDescription>
      </DialogHeader>
      <AgentRunCard
        :state="runState"
        @open-draft="openDraft"
        @open-page="openRunPage"
        @open-source="(p) => ((runSheetOpen = false), openSource(p))"
        @retried="(r) => showRun(r.id)"
      />
    </DialogContent>
  </Dialog>

  <!-- Narrow screens hide the agent panel; the same box opens here. -->
  <Dialog v-if="wiki" v-model:open="addSheetOpen">
    <DialogContent class="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>Add a source</DialogTitle>
        <DialogDescription>Paste a web address, choose a PDF, or start a page of pasted text. It is saved to this wiki’s sources.</DialogDescription>
      </DialogHeader>
      <AgentAddSource
        :busy="adding"
        :progress="addProgress"
        :upload-progress="uploadProgress"
        :add="addSource"
        :upload-pdf="uploadPdf"
        :cancel="cancelAdd"
        autofocus
        hide-label
        @added="onSourceAdded"
        @open="openSource"
        @new-page="newPage"
      />
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.workspace {
  display: grid;
  grid-template-columns: 260px minmax(0, 1fr) 300px;
  height: 100svh;
}
.workspace__tree,
.workspace__agent {
  display: flex; flex-direction: column; min-height: 0;
  background: var(--app-panel-2);
}
.workspace__tree { border-right: 1px solid var(--app-border); }
.workspace__agent { border-left: 1px solid var(--app-border); }
.workspace__agent.is-drop { outline: 2px dashed var(--app-accent, #7c9ff0); outline-offset: -6px; }
.workspace__filetree { flex: 1; min-height: 0; overflow: auto; border: 0; border-radius: 0; background: transparent; }
.workspace__reader { display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: auto; background: var(--app-panel); }
/* The reader's bar stays put, so "Open PDF" opens at the page being read. */
.workspace__reader > .workspace__bar { position: sticky; top: 0; z-index: 2; flex-shrink: 0; background: var(--app-panel); }
.workspace__bar {
  display: flex; align-items: center; gap: 8px; min-height: 45px; padding: 0 16px;
  border-bottom: 1px solid var(--app-border);
}
.workspace__props {
  display: grid; grid-template-columns: max-content 1fr; gap: 2px 12px;
  margin: 16px 24px 0; padding: 8px 12px; border: 1px solid var(--app-border); border-radius: 8px;
  font-size: 12px;
}
.workspace__props dt { color: var(--app-muted); font-family: ui-monospace, monospace; }
.workspace__props dd { margin: 0; font-family: ui-monospace, monospace; overflow-wrap: anywhere; }
/* Raw markdown view: fills the reader below the headers, laid out like the rich editor (no frame). */
.workspace__raw {
  flex: 1 0 60vh; margin: 0; padding: 24px 32px 64px; resize: none;
  border: 0; border-radius: 0; background: var(--app-panel); color: var(--app-text);
  font: 13px/1.7 ui-monospace, monospace; tab-size: 2; outline: none;
}
.workspace__raw[readonly] { color: var(--app-muted); }
.workspace__source { margin: 12px 24px 0; font-size: 12px; color: var(--app-muted); }
.workspace__notice {
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
  margin: 8px 24px 0; padding: 8px 12px; border: 1px solid var(--app-border); border-radius: 8px;
  font-size: 12px;
}
.workspace__instruction { display: flex; flex-direction: column; gap: 4px; margin: 8px 24px 0; }
.workspace__add-sheet { display: none; }
.workspace__banner {
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
  margin: 8px 24px 0; padding: 8px 12px; border-radius: 8px;
  background: color-mix(in oklab, var(--app-accent, #7c9ff0) 14%, transparent);
  font-size: 12px;
}
.workspace__banner-sheet { display: none; }
.workspace__draft { border-style: dashed; }
.workspace__runbar { display: none; }
@media (max-width: 1023px) {
  .workspace { grid-template-columns: 240px minmax(0, 1fr); }
  .workspace__agent { display: none; }
  .workspace__add-sheet { display: inline-flex; }
  .workspace__banner-sheet { display: inline-flex; }
  .workspace__runbar {
    position: sticky; top: 0; z-index: 3; display: flex; align-items: center; gap: 8px;
    padding: 6px 16px; border-bottom: 1px solid var(--app-border); background: var(--app-panel-2);
  }
}
@media (max-width: 719px) {
  .workspace { grid-template-columns: 1fr; grid-template-rows: auto 1fr; height: auto; min-height: 100svh; }
  .workspace__tree { border-right: 0; border-bottom: 1px solid var(--app-border); max-height: 45svh; }
  .workspace__reader { overflow: visible; }
}
</style>
