<script setup lang="ts">
// The agent run as it happens (F6.15): status, the agent's plan and notes, a
// line per tool call, the pages it writes (each opening its draft while the
// run is going, F6.19), warnings, and a footer with time and tokens.
import { AlertTriangleIcon, CheckIcon, FileTextIcon, LoaderCircleIcon, RotateCcwIcon, SquareIcon, XIcon } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import type { AgentRun } from '~~/shared/types'
import type { AgentRunState } from '~/composables/useAgentRun'

const props = defineProps<{ state: AgentRunState; compact?: boolean }>()
const emit = defineEmits<{ openDraft: [path: string]; openPage: [path: string]; retried: [run: AgentRun]; openSource: [path: string] }>()

const s = props.state
const busy = ref(false)
const actionError = ref('')
const now = ref(Date.now())
const tick = setInterval(() => (now.value = Date.now()), 1000)
onBeforeUnmount(() => clearInterval(tick))

const run = computed(() => s.run.value)

/** The agent's prose, without its `Summary:` line (shown on its own below). */
const texts = computed(() => s.texts.value.map((t) => t.replace(/^\s*\**Summary:?\**:?.*$/gim, '').trim()).filter(Boolean))

const statusText = computed(() => {
  const r = run.value
  switch (s.status.value) {
    case 'queued':
      return r?.position ? `Waiting (${r.position} ahead)` : 'Waiting to start'
    case 'running':
      return s.steps.value.length || s.texts.value.length ? 'Working' : (s.statusDetail.value ?? 'Starting')
    case 'applied':
      return 'Done'
    case 'discarded':
      return 'No changes'
    case 'failed':
      return 'Failed'
    case 'cancelled':
      return 'Stopped'
    default:
      return ''
  }
})

const opLabel = (op: string) => (op === 'add' ? 'Created' : op === 'delete' ? 'Deleted' : 'Updated')

const duration = computed(() => {
  const r = run.value
  if (!r?.startedAt) return ''
  const end = s.ended.value ? (r.endedAt ? Date.parse(r.endedAt) : Date.parse(r.startedAt) + (s.ended.value.durationMs || 0)) : now.value
  const secs = Math.max(0, Math.round((end - Date.parse(r.startedAt)) / 1000))
  return secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${secs % 60}s`
})

/** Every token the model read or wrote, cached ones included (most input is cache reads). */
const tokens = computed(() => {
  const t = s.ended.value?.tokens ?? s.usage.value
  if (!t) return ''
  const n = (t.input ?? 0) + (t.output ?? 0) + (t.cacheRead ?? 0) + (t.cacheWrite ?? 0)
  return n ? `${n >= 1000 ? `${(n / 1000).toFixed(1)}k` : n} tokens` : ''
})

const toolCalls = computed(() => s.usage.value?.toolCalls ?? run.value?.toolCalls ?? 0)

/** The last steps; earlier ones fold into a count. */
const shownSteps = computed(() => (props.compact ? s.steps.value.slice(-3) : s.steps.value.slice(-12)))
const hiddenSteps = computed(() => s.steps.value.length - shownSteps.value.length)

/** What screen readers hear: status changes and new pages, not every tool call. */
const announce = computed(() => {
  const pages = s.pages.value.length
  return `${statusText.value}${pages ? `. ${pages} ${pages === 1 ? 'page' : 'pages'} written` : ''}`
})

async function stop() {
  busy.value = true
  actionError.value = ''
  try {
    await s.cancel()
  } catch (e) {
    actionError.value = apiErrorMessage(e, 'Couldn’t stop the run.')
  } finally {
    busy.value = false
  }
}

async function retry() {
  busy.value = true
  actionError.value = ''
  try {
    emit('retried', await s.retry())
  } catch (e) {
    actionError.value = apiErrorMessage(e, 'Couldn’t start the agent again.')
  } finally {
    busy.value = false
  }
}

function openFile(path: string) {
  if (s.active.value) emit('openDraft', path)
  else emit('openPage', path)
}
</script>

<template>
  <article class="run-card" :aria-busy="s.active.value">
    <header class="flex items-start gap-2">
      <LoaderCircleIcon v-if="s.active.value" class="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden="true" />
      <CheckIcon v-else-if="s.status.value === 'applied'" class="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden="true" />
      <XIcon v-else class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div class="min-w-0 flex-1">
        <button
          v-if="run?.sourcePath"
          type="button"
          class="block max-w-full truncate text-left text-sm font-medium hover:underline"
          @click="emit('openSource', run.sourcePath)"
        >
          {{ run.sourceTitle ?? run.sourcePath }}
        </button>
        <p v-else class="text-sm font-medium">{{ run?.sourceTitle ?? 'Agent run' }}</p>
        <p class="text-xs text-muted-foreground">{{ statusText }}</p>
      </div>
    </header>
    <p class="sr-only" aria-live="polite">{{ announce }}</p>
    <p v-if="s.error.value" role="alert" class="text-xs text-destructive">{{ s.error.value }}</p>

    <template v-if="!compact">
      <div v-for="(t, i) in texts" :key="i" class="run-card__text">{{ t }}</div>
    </template>

    <ol v-if="shownSteps.length" class="run-card__steps">
      <li v-if="hiddenSteps > 0" class="text-muted-foreground">{{ hiddenSteps }} earlier {{ hiddenSteps === 1 ? 'step' : 'steps' }}</li>
      <li v-for="step in shownSteps" :key="step.id" :class="{ 'text-muted-foreground': step.state === 'error' }">
        <LoaderCircleIcon v-if="step.state === 'running'" class="size-3 shrink-0 animate-spin" aria-hidden="true" />
        <CheckIcon v-else-if="step.state === 'ok'" class="size-3 shrink-0 text-emerald-600" aria-hidden="true" />
        <XIcon v-else class="size-3 shrink-0" aria-hidden="true" />
        <span class="min-w-0 truncate" :title="step.error ?? step.label">{{ step.label }}</span>
      </li>
    </ol>

    <section v-if="s.pages.value.length" aria-label="Pages">
      <h3 class="run-card__heading">Pages</h3>
      <ul class="flex flex-col gap-0.5">
        <li v-for="p in s.pages.value" :key="p.path">
          <button
            type="button"
            class="flex w-full items-center gap-1.5 text-left text-xs hover:underline disabled:no-underline disabled:opacity-60"
            :disabled="!s.active.value && p.op === 'delete'"
            @click="openFile(p.path)"
          >
            <FileTextIcon class="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span class="text-muted-foreground">{{ opLabel(p.op) }}</span>
            <span class="min-w-0 truncate font-mono">{{ p.path }}</span>
          </button>
        </li>
      </ul>
    </section>

    <ul v-if="s.warnings.value.length" class="flex flex-col gap-1" aria-label="Warnings">
      <li v-for="(w, i) in s.warnings.value" :key="i" class="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400">
        <AlertTriangleIcon class="mt-0.5 size-3 shrink-0" aria-hidden="true" />
        <span>{{ w.text }}</span>
      </li>
    </ul>

    <ul v-if="s.notes.value.length && !compact" class="flex flex-col gap-0.5">
      <li v-for="(n, i) in s.notes.value" :key="i" class="text-xs text-muted-foreground">{{ n }}</li>
    </ul>

    <p v-if="s.ended.value?.summary && s.status.value === 'applied'" class="text-sm">{{ s.ended.value.summary }}</p>
    <p v-else-if="s.ended.value?.reason ?? run?.reason" class="text-sm" :class="{ 'text-destructive': s.status.value === 'failed' }">
      {{ s.ended.value?.reason ?? run?.reason }}
    </p>
    <p v-if="actionError" role="alert" class="text-xs text-destructive">{{ actionError }}</p>

    <footer class="flex items-center gap-2 text-xs text-muted-foreground">
      <span v-if="duration">{{ duration }}</span>
      <span v-if="toolCalls">· {{ toolCalls }} {{ toolCalls === 1 ? 'step' : 'steps' }}</span>
      <span v-if="tokens">· {{ tokens }}</span>
      <Button v-if="s.active.value" class="ml-auto" size="sm" variant="outline" :disabled="busy" @click="stop">
        <SquareIcon /> Stop<span class="sr-only"> the agent run</span>
      </Button>
      <Button
        v-else-if="s.status.value === 'failed' || s.status.value === 'cancelled'"
        class="ml-auto"
        size="sm"
        variant="outline"
        :disabled="busy || !run?.sourceId"
        @click="retry"
      >
        <RotateCcwIcon /> Retry<span class="sr-only"> the agent run</span>
      </Button>
    </footer>
  </article>
</template>

<style scoped>
.run-card { display: flex; flex-direction: column; gap: 10px; padding: 12px; border: 1px solid var(--app-border); border-radius: 8px; background: var(--background); }
.run-card__text { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 13px; line-height: 1.45; }
.run-card__steps { display: flex; flex-direction: column; gap: 3px; max-height: 240px; overflow: auto; font-size: 12px; }
.run-card__steps li { display: flex; align-items: center; gap: 6px; }
.run-card__heading { margin-bottom: 4px; font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--app-muted); }
</style>
