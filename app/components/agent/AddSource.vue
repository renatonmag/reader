<script setup lang="ts">
// The agent panel's "Add a source" box (F3.11): a URL, an optional
// instruction, progress while it's added, and errors with their next step.
import { LoaderCircleIcon, PlusIcon } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { IngestProgress, SourceSummary } from '~~/shared/types'
import type { AddSourceError, AddSourceInput } from '~/composables/useSources'

const props = defineProps<{
  busy: boolean
  progress: IngestProgress | null
  add: (input: AddSourceInput) => Promise<SourceSummary>
  cancel: () => void
  autofocus?: boolean
  /** In a dialog whose title already says "Add a source", the label is for screen readers only. */
  hideLabel?: boolean
}>()
const emit = defineEmits<{ added: [source: SourceSummary]; open: [path: string] }>()

const url = ref('')
const instruction = ref('')
const showInstruction = ref(false)
const error = ref<AddSourceError | null>(null)
const urlId = useId()
const instructionId = useId()
const errorId = useId()
const urlInput = ref<{ $el?: HTMLInputElement } | null>(null)

onMounted(() => {
  if (props.autofocus) (urlInput.value?.$el as HTMLInputElement | undefined)?.focus()
})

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
    case 'commit':
      return 'Committing…'
  }
  return ''
})

/** What the owner typed, with https:// added when there's no scheme. */
function normalized(raw: string) {
  const s = raw.trim()
  if (!s) return ''
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`
}

async function submit(allowDuplicate = false) {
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
    const source = await props.add({
      url: value,
      instruction: instruction.value.trim() || undefined,
      allowDuplicate: allowDuplicate || undefined,
    })
    url.value = ''
    instruction.value = ''
    showInstruction.value = false
    emit('added', source)
  } catch (e) {
    const err = e as AddSourceError
    if (err.error !== 'cancelled') error.value = err
  }
}

const fetchedOn = computed(() => {
  const at = error.value?.fetchedAt
  return at ? new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : ''
})
</script>

<template>
  <form class="flex flex-col gap-2" novalidate @submit.prevent="submit()">
    <label :for="urlId" class="text-sm font-medium" :class="{ 'sr-only': hideLabel }">Add a source</label>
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
        :aria-invalid="!!error || undefined"
        :aria-describedby="error ? errorId : undefined"
        class="min-w-0 flex-1"
      />
      <Button v-if="!busy" type="submit" :disabled="!url.trim()">Add</Button>
      <Button v-else type="button" variant="outline" @click="cancel">Cancel</Button>
    </div>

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
        placeholder="e.g. focus on pricing"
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
          Already added on {{ fetchedOn }} as <span class="font-mono">{{ error.path }}</span>.
        </p>
        <div class="flex gap-2">
          <Button type="button" size="sm" variant="outline" @click="error.path && emit('open', error.path)">Open</Button>
          <Button type="button" size="sm" variant="outline" @click="submit(true)">Add new snapshot</Button>
        </div>
      </template>
      <p v-else class="text-destructive">{{ error.message }}</p>
    </div>
  </form>
</template>
