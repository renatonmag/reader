<script setup lang="ts">
// A row of the wiki's page tree. **Sources** and pasted-text sources get a
// context menu (F5): **New page** on the folder, **Open** and **Delete…** on a
// text source. Other rows keep the browser's own menu.
import { FileIcon, FilePlusIcon, FileTextIcon, PencilLineIcon, TrashIcon } from '@lucide/vue'
import { FileTreeFile, FileTreeFolder } from '@/components/ai-elements/file-tree'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from '@/components/ui/context-menu'
import type { TreeNode } from '~/composables/useBundles'

const props = defineProps<{ node: TreeNode; selected: string | null }>()
const actions = inject(TREE_ACTIONS, null)

const isSources = computed(() => props.node.path === 'raw' && !!props.node.children)
const isText = computed(() => !props.node.children && props.node.kind === 'text')
</script>

<template>
  <ContextMenu v-if="isSources && actions">
    <ContextMenuTrigger as-child>
      <FileTreeFolder :path="node.path" :name="node.name">
        <WikiTreeNode v-for="c in node.children" :key="c.path" :node="c" :selected="selected" />
        <p v-if="!node.children!.length" class="px-2 py-1 pl-9 text-xs text-muted-foreground">No sources yet</p>
      </FileTreeFolder>
    </ContextMenuTrigger>
    <ContextMenuContent class="w-48">
      <ContextMenuItem :disabled="!actions.canCreate()" @select="actions.newPage()">
        <FilePlusIcon /> New page
      </ContextMenuItem>
    </ContextMenuContent>
  </ContextMenu>
  <FileTreeFolder v-else-if="node.children" :path="node.path" :name="node.name">
    <WikiTreeNode v-for="c in node.children" :key="c.path" :node="c" :selected="selected" />
  </FileTreeFolder>

  <!-- A text source has its own menu; other files stop the event so the Sources menu doesn't open over them. -->
  <ContextMenu v-else-if="isText && actions">
    <ContextMenuTrigger as-child>
      <FileTreeFile
        :path="node.path"
        :name="node.name"
        :title="node.path"
        :class="{ 'is-selected': node.path === selected }"
        @contextmenu.stop
      >
        <span class="size-4 shrink-0" />
        <PencilLineIcon class="size-4 shrink-0 text-muted-foreground" aria-label="Pasted text" />
        <span class="truncate">{{ node.name }}</span>
        <AgentIngestChip v-if="node.ingest" dot :ingest="node.ingest" :kind="node.kind" />
      </FileTreeFile>
    </ContextMenuTrigger>
    <ContextMenuContent class="w-44">
      <ContextMenuItem @select="actions.open(node.path)"><FileTextIcon /> Open</ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem variant="destructive" @select="actions.deleteSource(node.path)"><TrashIcon /> Delete…</ContextMenuItem>
    </ContextMenuContent>
  </ContextMenu>
  <FileTreeFile
    v-else
    :path="node.path"
    :name="node.name"
    :title="node.path"
    :class="{ 'is-selected': node.path === selected }"
    @contextmenu.stop
  >
    <span class="size-4 shrink-0" />
    <FileIcon v-if="node.kind === 'pdf'" class="size-4 shrink-0 text-muted-foreground" aria-label="PDF" />
    <FileTextIcon v-else class="size-4 shrink-0 text-muted-foreground" />
    <span class="truncate">{{ node.name.replace(/\.md$/i, '') }}</span>
    <AgentIngestChip v-if="node.ingest" dot :ingest="node.ingest" :kind="node.kind" />
  </FileTreeFile>
</template>
