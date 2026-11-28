<script setup lang="ts">
// The agent panel's "Add a source" box: a Link tab (F3.11), a PDF tab
// (F4.12) and a Text tab (F5.14, **New page** without right-click), one
// optional instruction, progress while the source is added, and errors with
// their next step.
import { FilePlusIcon, FileTextIcon, LoaderCircleIcon, PlusIcon } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { IngestProgress, SourceSummary } from '~~/shared/types'
import type { AddSourceError, AddSourceInput, UploadProgress } from '~/composables/useSources'

const props = defineProps<{
  busy: boolean
  progress: IngestProgress | null
  uploadProgress?: UploadProgress | null
  add: (input: AddSourceInput) => Promise<SourceSummary>
  uploadPdf: (file: File) => Promise<string>
  cancel: () => void
  autofocus?: boolean
  /** In a dialog whose title already says "Add a source", the label is for screen readers only. */
  hideLabel?: boolean
}>()
const emit = defineEmits<{ added: [source: SourceSummary]; open: [path: string]; 'new-page': [instruction: string] }>()

const tab = ref<'url' | 'pdf' | 'text'>('url')
const url = ref('')
const instruction = ref('')
const showInstruction = ref(false)
const error = ref<AddSourceError | null>(null)
const urlId = useId()
const instructionId = useId()
const errorId = useId()
const labelId = useId()
const urlInput = ref<{ $el?: HTMLInputElement } | null>(null)

/** The chosen PDF, and once uploaded, the staged blob's name (so a retry skips the upload). */
const pdf = ref<{ file: File; original: string | null } | null>(null)
/** On a PDF duplicate: the earlier source's original, which "Add again" converts without uploading. */
const errorOriginal = ref<string | null>(null)

onMounted(() => {
  if (props.autofocus) (urlInput.value?.$el as HTMLInputElement | undefined)?.focus()
})

const mb = (n: number) => (n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)

const stepText = computed(() => {
  const p = props.progress
  if (!p) return ''
  switch (p.step) {
    case 'fetch':
      return p.detail ? `Fetching ${p.detail}…` : 'Fetching…'
    case 'extract':
      return 'Extracting article…'
    case 'images':
      return p.detail ? `Saving images (${p.detail})…` : 'Saving images…'
    case 'upload': {
      const u = props.uploadProgress
      return u && u.loaded ? `Uploading ${mb(u.loaded)} of ${mb(u.total)} MB…` : 'Checking the file…'
    }
    case 'open':
      return 'Opening PDF…'
    case 'pages':
      return p.detail && !p.detail.startsWith('0 ') ? `Reading page ${p.detail}…` : 'Reading pages…'
    case 'build':
      return 'Building markdown…'
    case 'save':
      return 'Saving…'
  }
  return ''
})

/** What the owner typed, with https:// added when there's no scheme. */
function normalized(raw: string) {
  const s = raw.trim()
  if (!s) return ''
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`
}

function done(source: SourceSummary) {
  url.value = ''
  pdf.value = null
  instruction.value = ''
  showInstruction.value = false
  emit('added', source)
}

async function submitUrl(allowDuplicate = false) {
  if (props.busy) return
  error.value = null
  const value = normalized(url.value)
  let ok = false
  try {
    const u = new URL(value)
    ok = u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    ok = false
  }
  if (!ok) {
    error.value = { status: 400, error: 'invalid_url', message: 'That doesn’t look like a web address.' }
    return
  }
  try {
    done(
      await props.add({
        url: value,
        instruction: instruction.value.trim() || undefined,
        allowDuplicate: allowDuplicate || undefined,
      }),
    )
  } catch (e) {
    const err = e as AddSourceError
    if (err.error !== 'cancelled') error.value = err
  }
}

/** Uploads (unless already staged) and converts the chosen PDF. */
async function submitPdf(allowDuplicate = false) {
  const chosen = pdf.value
  if (props.busy || !chosen) return
  error.value = null
  try {
    if (allowDuplicate && !chosen.original) {
      // "Add again": the earlier source's original is already in the wiki.
      chosen.original = errorOriginal.value
    }
    chosen.original ??= await props.uploadPdf(chosen.file)
    done(
      await props.add({
        kind: 'pdf',
        original: chosen.original!,
        filename: chosen.file.name,
        instruction: instruction.value.trim() || undefined,
        allowDuplicate: allowDuplicate || undefined,
      }),
    )
  } catch (e) {
    const err = e as AddSourceError
    if (err.error === 'upload_not_found') chosen.original = null
    if (err.error === 'duplicate') errorOriginal.value = err.original ?? chosen.original
    if (err.error !== 'cancelled') error.value = err
  }
}
/** Picks (or drops) a PDF and starts adding it. Also called by the panel-wide drop target. */
function addPdf(file: File) {
  if (props.busy) return
  tab.value = 'pdf'
  pdf.value = { file, original: null }
  errorOriginal.value = null
  void submitPdf()
}

function submit(allowDuplicate = false) {
  if (tab.value === 'text') return newPage()
  return tab.value === 'pdf' ? submitPdf(allowDuplicate) : submitUrl(allowDuplicate)
}

/** The Text tab: an empty page under Sources, opened in the editor (the instruction goes with it). */
function newPage() {
  if (props.busy) return
  emit('new-page', instruction.value.trim())
  instruction.value = ''
  showInstruction.value = false
}

watch(tab, () => {
  if (!props.busy) error.value = null
})

defineExpose({ addPdf })

const addedOn = computed(() => {
  const at = error.value?.fetchedAt
  return at ? new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : ''
})

/** Conversion errors where re-running the conversion (not the upload) can help. */
const canRetry = computed(() => tab.value === 'pdf' && !!pdf.value && error.value && !['duplicate', 'not_a_pdf', 'too_large', 'too_many_pages', 'encrypted', 'no_text_layer'].includes(error.value.error))
</script>

<template>
  <form class="flex flex-col gap-2" novalidate :aria-labelledby="labelId" @submit.prevent="submit()">
    <span :id="labelId" class="text-sm font-medium" :class="{ 'sr-only': hideLabel }">Add a source</span>
    <Tabs v-model="tab" class="gap-2">
      <TabsList class="w-full">
        <TabsTrigger value="url" :disabled="busy">Link</TabsTrigger>
        <TabsTrigger value="pdf" :disabled="busy">PDF</TabsTrigger>
        <TabsTrigger value="text" :disabled="busy">Text</TabsTrigger>
      </TabsList>

      <TabsContent value="url" class="flex flex-col gap-2">
        <label :for="urlId" class="sr-only">Web address</label>
        <div class="flex gap-2">
          <Input
            :id="urlId"
            ref="urlInput"
            v-model="url"
            type="url"
            inputmode="url"
            autocomplete="url"
            placeholder="Paste a web address"
            :disabled="busy"
            :aria-invalid="(!!error && tab === 'url') || undefined"
            :aria-describedby="error ? errorId : undefined"
            class="min-w-0 flex-1"
          />
          <Button v-if="!busy" type="submit" :disabled="!url.trim()">Add</Button>
          <Button v-else type="button" variant="outline" @click="cancel">Cancel</Button>
        </div>
      </TabsContent>

      <TabsContent value="pdf" class="flex flex-col gap-2">
        <AgentPdfDrop v-if="!pdf" :disabled="busy" :describedby="error ? errorId : undefined" @file="addPdf" />
        <div v-else class="flex items-center gap-2 rounded-md border px-2 py-1.5 text-sm">
          <FileTextIcon class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span class="min-w-0 flex-1 truncate" :title="pdf.file.name">{{ pdf.file.name }}</span>
          <Button v-if="busy" type="button" size="sm" variant="outline" @click="cancel">Cancel</Button>
          <Button v-else type="button" size="sm" variant="ghost" @click="(pdf = null), (error = null)">Change</Button>
        </div>
      </TabsContent>

      <TabsContent value="text" class="flex flex-col gap-2">
        <p class="text-xs text-muted-foreground">
          Opens a new page under Sources. Paste or type into it; it saves as you go. You can also right-click Sources.
        </p>
        <Button type="submit" variant="outline" class="self-start" :disabled="busy"><FilePlusIcon /> New page</Button>
      </TabsContent>
    </Tabs>

    <button
      v-if="!showInstruction"
      type="button"
      class="flex items-center gap-1 self-start text-xs text-muted-foreground hover:text-foreground"
      :disabled="busy"
      @click="showInstruction = true"
    >
      <PlusIcon class="size-3" /> Add instruction
    </button>
    <template v-else>
      <label :for="instructionId" class="text-xs text-muted-foreground">Instruction for the agent (optional)</label>
      <textarea
        :id="instructionId"
        v-model="instruction"
        rows="2"
        maxlength="500"
        :placeholder="tab === 'pdf' ? 'e.g. only chapter 3 matters' : tab === 'text' ? 'e.g. only the pricing section matters' : 'e.g. focus on pricing'"
        :disabled="busy"
        class="rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
      />
    </template>

    <p class="sr-only" aria-live="polite">{{ busy ? stepText : '' }}</p>
    <p v-if="busy" class="flex items-center gap-2 text-xs text-muted-foreground" aria-hidden="true">
      <LoaderCircleIcon class="size-3.5 animate-spin" /> {{ stepText }}
    </p>

    <div v-if="error" :id="errorId" role="alert" class="flex flex-col gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-2 text-xs">
      <template v-if="error.error === 'duplicate'">
        <p>
          Already added<template v-if="addedOn"> on {{ addedOn }}</template> as <span class="font-mono">{{ error.path }}</span>.
        </p>
        <div class="flex gap-2">
          <Button type="button" size="sm" variant="outline" @click="error.path && emit('open', error.path)">Open</Button>
          <Button type="button" size="sm" variant="outline" @click="submit(true)">
            {{ tab === 'pdf' ? 'Add again' : 'Add new snapshot' }}
          </Button>
        </div>
      </template>
      <template v-else>
        <p class="text-destructive">{{ error.message }}</p>
        <div v-if="canRetry" class="flex gap-2">
          <Button type="button" size="sm" variant="outline" @click="submitPdf()">Try again</Button>
        </div>
      </template>
    </div>
  </form>
</template>
