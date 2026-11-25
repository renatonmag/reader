<script setup lang="ts">
import { FileTextIcon } from '@lucide/vue'
import { FileTreeFile, FileTreeFolder } from '@/components/ai-elements/file-tree'
import type { TreeNode } from '~/composables/useBundles'

defineProps<{ node: TreeNode }>()
const { selectedPath } = useBundles()
</script>

<template>
  <FileTreeFolder v-if="node.children" :path="node.path" :name="node.name">
    <BundleTreeNode v-for="c in node.children" :key="c.path" :node="c" />
  </FileTreeFolder>
  <FileTreeFile
    v-else
    :path="node.path"
    :name="node.name"
    :title="node.name"
    :class="{ 'is-selected': node.path === selectedPath }"
  >
    <span class="size-4 shrink-0" />
    <FileTextIcon class="size-4 shrink-0 text-muted-foreground" />
    <span class="truncate">{{ node.name.replace(/\.(md|markdown)$/i, '') }}</span>
  </FileTreeFile>
</template>
