<script setup lang="ts">
import { FolderPlusIcon, XIcon } from '@lucide/vue'
import { FileTree } from '@/components/ai-elements/file-tree'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { ChatThread } from '~~/shared/types'
import type { ChatScope } from '~/composables/useBundles'

defineProps<{ chats: ChatThread[]; activeId: string | null; scope: ChatScope | null }>()
const emit = defineEmits<{ select: [id: string]; remove: [id: string]; newChat: [] }>()

const tab = useState<'chats' | 'bundles'>('left-tab', () => 'chats')

function when(ts: number) {
  const d = new Date(ts)
  const today = new Date().toDateString() === d.toDateString()
  return today
    ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString([], { month: 'short', day: 'numeric' })
}

const { descendants } = useChats()

function count(c: ChatThread) {
  return c.messages.filter((m) => m.role === 'user').length
}

function branchCount(c: ChatThread) {
  return descendants(c.id).length
}

const badge: Record<ChatThread['context']['kind'], string> = {
  selection: 'Text', pages: 'Pages', document: 'Doc', note: 'Note',
}

// ---- Bundles ----
const bundles = useBundles()
onMounted(bundles.load)

const folderInput = ref<HTMLInputElement>()
const bundleError = ref('')
const expanded = useState('bundle-expanded', () => new Set<string>())

async function onFolder(e: Event) {
  const input = e.target as HTMLInputElement
  bundleError.value = ''
  const files = input.files ? [...input.files] : []
  input.value = ''
  if (files.length === 0) return
  const n = await bundles.addFromFiles(files)
  if (!n) bundleError.value = 'That folder has no markdown (.md) files.'
  else {
    const root = (files[0]!.webkitRelativePath || '').split('/')[0]
    if (root) expanded.value = new Set([...expanded.value, root])
  }
}

function removeBundle(id: string, name: string) {
  if (confirm(`Remove the bundle "${name}" from the app? Its files on disk are not touched.`)) {
    bundles.remove(id)
  }
}

const selectedPath = computed({
  get: () => bundles.selectedPath.value ?? undefined,
  set: (p) => {
    // Folders are selectable in the tree too; only notes change the selection.
    if (p && bundles.resolve(p)) bundles.selectedPath.value = p
  },
})
</script>

<template>
  <aside class="sidebar">
    <Tabs v-model="tab" class="sidebar__tabs">
      <header class="sidebar__header">
        <TabsList class="sidebar__tablist">
          <TabsTrigger value="chats">Chats</TabsTrigger>
          <TabsTrigger value="bundles">Bundles</TabsTrigger>
        </TabsList>
        <button
          v-if="tab === 'chats'"
          class="btn btn--small"
          :disabled="!scope"
          :title="scope?.kind === 'bundle' ? 'Start a thread about the selected note' : 'Start a thread about the whole document'"
          @click="emit('newChat')"
        >
          + New
        </button>
        <button
          v-else
          class="btn btn--small sidebar__icon-btn"
          title="Add a local folder of markdown notes as a bundle"
          @click="folderInput?.click()"
        >
          <FolderPlusIcon class="size-4" /> Folder
        </button>
        <input ref="folderInput" type="file" webkitdirectory multiple hidden @change="onFolder" />
      </header>

      <TabsContent value="chats" class="sidebar__pane">
        <div v-if="scope" class="sidebar__scope muted small">
          {{ scope.kind === 'bundle' ? 'Bundle' : 'PDF' }} · <strong>{{ scope.name }}</strong>
        </div>
        <p v-if="!scope" class="muted small pad sidebar__hint">
          Open a PDF, or select a note in <button class="link-btn" @click="tab = 'bundles'">Bundles</button>, to see its chats.
        </p>
        <p v-else-if="chats.length === 0" class="muted small pad sidebar__hint">
          <template v-if="scope.kind === 'bundle'">No chats about this bundle yet. Click <strong>+ New</strong> to ask about the selected note.</template>
          <template v-else>No chats yet. Select text or tick pages in the PDF, then ask a question.</template>
        </p>

        <ul v-if="scope" class="sidebar__list">
          <li
            v-for="c in chats"
            :key="c.id"
            class="sidebar__item"
            :class="{ 'is-active': c.id === activeId }"
            @click="emit('select', c.id)"
          >
            <span class="badge" :class="`badge--${c.context.kind}`">{{ badge[c.context.kind] }}</span>
            <div class="sidebar__item-main">
              <div class="sidebar__item-title">{{ c.title }}</div>
              <div class="muted small">{{ when(c.updatedAt) }} · {{ count(c) }} question{{ count(c) === 1 ? '' : 's' }}<template v-if="branchCount(c)"> · ↳ {{ branchCount(c) }} branch{{ branchCount(c) === 1 ? '' : 'es' }}</template></div>
            </div>
            <button class="icon-btn sidebar__delete" title="Delete chat" @click.stop="emit('remove', c.id)">×</button>
          </li>
        </ul>
      </TabsContent>

      <TabsContent value="bundles" class="sidebar__pane">
        <p v-if="bundleError" class="error small pad sidebar__hint">{{ bundleError }}</p>
        <div v-if="bundles.bundles.value.length === 0" class="muted small pad sidebar__hint">
          <p>No bundles yet. A bundle is a folder of markdown notes.</p>
          <button class="btn btn--small" @click="folderInput?.click()">Choose a local folder</button>
        </div>
        <FileTree
          v-else
          v-model:selected-path="selectedPath"
          :expanded="expanded"
          class="sidebar__tree"
          @expanded-change="expanded = $event"
        >
          <div v-for="b in bundles.tree.value" :key="b.path" class="sidebar__bundle">
            <BundleTreeNode :node="b" />
            <button
              class="icon-btn sidebar__bundle-remove"
              title="Remove bundle"
              @click.stop="removeBundle(b.path, b.name)"
            >
              <XIcon class="size-3.5" />
            </button>
          </div>
        </FileTree>
      </TabsContent>
    </Tabs>
    <AccountMenu />
  </aside>
</template>
