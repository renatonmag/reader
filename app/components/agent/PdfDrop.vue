<script setup lang="ts">
// The PDF tab's drop zone (F4.12): a button that opens the file picker, and a
// drop target. Picking or dropping a file emits it; checks happen upstream.
import { FileUpIcon } from '@lucide/vue'

defineProps<{ disabled?: boolean; describedby?: string }>()
const emit = defineEmits<{ file: [file: File] }>()

const input = ref<HTMLInputElement>()
const over = ref(false)

function pick(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0]
  if (file) emit('file', file)
  ;(e.target as HTMLInputElement).value = ''
}

function drop(e: DragEvent) {
  over.value = false
  const file = e.dataTransfer?.files?.[0]
  if (file) emit('file', file)
}

defineExpose({ open: () => input.value?.click() })
</script>

<template>
  <button
    type="button"
    class="flex flex-col items-center gap-1 rounded-md border border-dashed px-3 py-5 text-center text-sm transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50"
    :class="over ? 'border-ring bg-muted/60' : 'border-input'"
    :disabled="disabled"
    :aria-describedby="describedby"
    @click="input?.click()"
    @dragover.prevent="over = true"
    @dragleave="over = false"
    @drop.prevent.stop="drop"
  >
    <FileUpIcon class="size-5 text-muted-foreground" aria-hidden="true" />
    <span class="font-medium">Choose a PDF</span>
    <span class="text-xs text-muted-foreground">or drop it here · up to 50 MB, 300 pages</span>
  </button>
  <input ref="input" type="file" accept="application/pdf,.pdf" class="sr-only" tabindex="-1" aria-hidden="true" @change="pick" />
</template>
