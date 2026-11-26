<script setup lang="ts">
// "Open PDF" (F4.15): a PDF source's original, shown with pdf.js (scripting
// off) at a given page. The bytes come from the blob route, which serves them
// as an attachment, so the browser's own PDF plugin never renders them.
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { PDFDocumentProxy } from 'pdfjs-dist'

const props = defineProps<{ wikiId: string; original: string; title: string; page: number }>()
const open = defineModel<boolean>('open', { required: true })

const doc = shallowRef<PDFDocumentProxy | null>(null)
const loading = ref(false)
const error = ref('')
const viewer = ref<{ reveal(page: number): Promise<void> } | null>(null)
let loadedKey = ''

watch(
  () => [open.value, props.wikiId, props.original] as const,
  async ([isOpen, wikiId, original]) => {
    if (!isOpen) return
    const key = `${wikiId}/${original}`
    if (key === loadedKey && doc.value) return void viewer.value?.reveal(props.page)
    loading.value = true
    error.value = ''
    try {
      const res = await fetch(`/api/wikis/${wikiId}/blobs/${original}`)
      if (!res.ok) throw new Error(res.status === 404 ? 'The original PDF is missing.' : `The server answered ${res.status}.`)
      const { loadPdf } = await import('~/utils/pdf')
      const next = await loadPdf(await res.arrayBuffer())
      void doc.value?.loadingTask.destroy()
      doc.value = next
      loadedKey = key
    } catch (e) {
      error.value = `Couldn’t open the PDF. ${(e as Error).message}`
    } finally {
      loading.value = false
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => void doc.value?.loadingTask.destroy())
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="flex h-[90svh] max-w-[min(100vw-2rem,980px)] flex-col gap-2 p-3 sm:max-w-[min(100vw-2rem,980px)]">
      <DialogHeader class="px-1">
        <DialogTitle class="truncate pr-8 text-base">{{ title }}</DialogTitle>
        <DialogDescription>Original PDF, opened at page {{ page }}.</DialogDescription>
      </DialogHeader>
      <p v-if="loading" class="p-4 text-sm text-muted-foreground" aria-live="polite">Opening PDF…</p>
      <p v-else-if="error" role="alert" class="p-4 text-sm text-destructive">{{ error }}</p>
      <div v-if="doc && !error" class="source-pdf min-h-0 flex-1">
        <PdfViewer ref="viewer" :doc="doc" :selected-pages="[]" :marks="[]" view-only @ready="viewer?.reveal(page)" />
      </div>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.source-pdf { display: flex; flex-direction: column; border: 1px solid var(--app-border); border-radius: 8px; overflow: hidden; }
.source-pdf :deep(.pdf) { flex: 1; min-height: 0; }
</style>
