<script setup lang="ts">
// The result of adding a source (F3.11), when no agent run was started for it (F6: else the run card shows it).
import { FileIcon, FileTextIcon } from '@lucide/vue'
import type { SourceSummary } from '~~/shared/types'

const props = defineProps<{ source: SourceSummary }>()
defineEmits<{ open: [path: string] }>()

const site = computed(() => {
  if (props.source.siteName) return props.source.siteName
  try {
    return props.source.url ? new URL(props.source.url).hostname : ''
  } catch {
    return ''
  }
})
</script>

<template>
  <article class="flex flex-col gap-1 rounded-md border bg-background p-3 text-sm">
    <button type="button" class="flex items-start gap-2 text-left font-medium hover:underline" @click="$emit('open', source.path)">
      <component :is="source.kind === 'pdf' ? FileIcon : FileTextIcon" class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <span class="min-w-0">{{ source.title }}</span>
    </button>
    <p class="text-xs text-muted-foreground">
      <span v-if="source.kind === 'text'">Pasted · </span><span v-if="site">{{ site }} · </span><span v-if="source.pageCount"
        >{{ source.pageCount.toLocaleString() }} {{ source.pageCount === 1 ? 'page' : 'pages' }} · </span
      >{{ source.wordCount.toLocaleString() }} words<span v-if="source.imageCount">
        · {{ source.imageCount }} {{ source.imageCount === 1 ? 'image' : 'images' }}</span
      >
    </p>
    <AgentIngestChip :ingest="source.ingest" :kind="source.kind" />
  </article>
</template>
