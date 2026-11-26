<script setup lang="ts">
import { FileIcon, FileTextIcon } from '@lucide/vue'
import { FileTreeFile, FileTreeFolder } from '@/components/ai-elements/file-tree'
import type { TreeNode } from '~/composables/useBundles'

defineProps<{ node: TreeNode; selected: string | null }>()
</script>

<template>
  <FileTreeFolder v-if="node.children" :path="node.path" :name="node.name">
    <WikiTreeNode v-for="c in node.children" :key="c.path" :node="c" :selected="selected" />
  </FileTreeFolder>
  <FileTreeFile
    v-else
    :path="node.path"
    :name="node.name"
    :title="node.path"
    :class="{ 'is-selected': node.path === selected }"
  >
    <span class="size-4 shrink-0" />
    <FileIcon v-if="node.kind === 'pdf'" class="size-4 shrink-0 text-muted-foreground" aria-label="PDF" />
    <FileTextIcon v-else class="size-4 shrink-0 text-muted-foreground" />
    <span class="truncate">{{ node.name.replace(/\.md$/i, '') }}</span>
  </FileTreeFile>
</template>
