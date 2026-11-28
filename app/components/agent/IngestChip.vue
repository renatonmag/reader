<script setup lang="ts">
// A source's ingest status (F6.16), in the tree and on source pages.
import type { SourceIngest } from '~~/shared/types'

const props = defineProps<{ ingest?: SourceIngest | null; kind?: 'url' | 'pdf' | 'text'; dot?: boolean }>()

const LABELS: Record<SourceIngest['status'], string> = {
  none: 'Not ingested',
  queued: 'Queued',
  running: 'Ingesting',
  ingested: 'Ingested',
  failed: 'Failed',
  changed: 'Changed since ingested',
}

const status = computed(() => props.ingest?.status ?? 'none')
const label = computed(() => (status.value === 'changed' && props.kind === 'text' ? 'Changed since the agent read it' : LABELS[status.value]))
const tone = computed(() => {
  switch (status.value) {
    case 'ingested':
      return 'bg-emerald-500'
    case 'queued':
    case 'running':
      return 'bg-sky-500 animate-pulse'
    case 'failed':
      return 'bg-destructive'
    case 'changed':
      return 'bg-amber-500'
    default:
      return 'bg-muted-foreground/40'
  }
})
</script>

<template>
  <span v-if="dot" class="ml-auto inline-block size-1.5 shrink-0 rounded-full" :class="tone" :title="label" role="img" :aria-label="label" />
  <span v-else class="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
    <span class="inline-block size-1.5 rounded-full" :class="tone" aria-hidden="true" />
    {{ label }}
  </span>
</template>
