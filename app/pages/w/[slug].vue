<script setup lang="ts">
// The wiki workspace (F2.10): page tree, a read-only view of the selected
// file, and a placeholder for the agent panel. F8 replaces the viewer with the
// full reader; F3–F6 fill the agent panel.
import { ArrowLeftIcon, EllipsisIcon, PencilIcon, TrashIcon } from '@lucide/vue'
import { FileTree } from '@/components/ai-elements/file-tree'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { WikiSummary } from '~~/shared/types'
import type { TreeNode } from '~/composables/useBundles'

const route = useRoute()
const router = useRouter()
const { wikis, templateName, loadTemplates } = useWikis()

const wiki = ref<WikiSummary | null>(null)
const notFound = ref(false)
const loadError = ref('')
const paths = ref<string[]>([])
const expanded = ref(new Set(['wiki', 'raw']))
const file = ref<{ path: string; content: string } | null>(null)
const fileError = ref('')
const renaming = ref(false)
const deleteOpen = ref(false)

const renameInput = ref<{ focus(): void }>()

/** The menu would return focus to its trigger; send it to the rename field instead. */
function focusRename(e: Event) {
  if (!renaming.value) return
  e.preventDefault()
  nextTick(() => renameInput.value?.focus())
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

watch(
  fileKey,
  async (key) => {
    file.value = null
    fileError.value = ''
    if (!key) return
    const [id, path] = key.split('\n') as [string, string]
    try {
      const res = await $fetch<{ path: string; content: string }>(`/api/wikis/${id}/file`, { query: { path } })
      if (fileKey.value === key) file.value = res
    } catch (e) {
      if (fileKey.value === key) fileError.value = apiErrorMessage(e, 'Could not open this file.')
    }
  },
  { immediate: true },
)

/** Folders first (`wiki` before `raw`), then files; dotfiles hidden but their folders kept. */
const tree = computed<TreeNode[]>(() => {
  const root: TreeNode = { name: '', path: '', children: [] }
  for (const p of paths.value) {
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
    n.children?.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    n.children?.forEach(sort)
  }
  sort(root)
  return root.children!
})

/** Splits YAML front matter off the top of a page; shown as properties, not markdown. */
const page = computed(() => {
  const content = file.value?.content ?? ''
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(content)
  if (!m) return { props: [] as [string, string][], body: content }
  const props = m[1]!
    .split(/\r?\n/)
    .map((line) => /^([\w-]+):\s*(.*)$/.exec(line))
    .filter((x): x is RegExpExecArray => !!x)
    .map((x) => [x[1]!, x[2]!] as [string, string])
  return { props, body: content.slice(m[0].length) }
})

function select(path: string) {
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
        <AccountMenu />
      </aside>

      <main class="workspace__reader">
        <header v-if="selected" class="workspace__bar">
          <span class="truncate font-mono text-xs text-muted-foreground">{{ selected }}</span>
          <span class="ml-auto shrink-0 text-xs text-muted-foreground">Read-only</span>
        </header>
        <p v-if="fileError" role="alert" class="p-4 text-sm text-destructive">{{ fileError }}</p>
        <template v-else-if="file">
          <dl v-if="page.props.length" class="workspace__props">
            <template v-for="[k, v] in page.props" :key="k">
              <dt>{{ k }}</dt>
              <dd>{{ v }}</dd>
            </template>
          </dl>
          <MarkdownEditor :key="`${wiki.id}:${file.path}`" class="note" readonly :markdown="page.body" />
        </template>
      </main>

      <aside class="workspace__agent" aria-label="Agent">
        <header class="workspace__bar"><span class="text-sm font-medium">Agent</span></header>
        <div class="flex flex-col gap-2 p-4 text-sm text-muted-foreground">
          <p>Adding sources and asking questions come next (F3–F6).</p>
          <p>For now you can read the files this wiki starts with: its schema, index, log and welcome page.</p>
        </div>
      </aside>
    </template>
  </div>

  <WikiDeleteDialog v-if="wiki" v-model:open="deleteOpen" :wiki="wiki" @deleted="navigateTo('/')" />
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
.workspace__filetree { flex: 1; min-height: 0; overflow: auto; border: 0; border-radius: 0; background: transparent; }
.workspace__reader { display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: auto; background: var(--app-panel); }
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
@media (max-width: 1023px) {
  .workspace { grid-template-columns: 240px minmax(0, 1fr); }
  .workspace__agent { display: none; }
}
@media (max-width: 719px) {
  .workspace { grid-template-columns: 1fr; grid-template-rows: auto 1fr; height: auto; min-height: 100svh; }
  .workspace__tree { border-right: 0; border-bottom: 1px solid var(--app-border); max-height: 45svh; }
  .workspace__reader { overflow: visible; }
}
</style>
