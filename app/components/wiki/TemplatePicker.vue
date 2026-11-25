<script setup lang="ts">
import type { WikiTemplateInfo } from '~~/shared/types'

const props = defineProps<{ templates: WikiTemplateInfo[] }>()
const model = defineModel<string>({ required: true })

const selected = computed(() => props.templates.find((t) => t.id === model.value))
const groupName = useId()
</script>

<template>
  <fieldset class="flex flex-col gap-3">
    <legend class="mb-2 text-sm font-medium">Template</legend>
    <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
      <label
        v-for="t in templates"
        :key="t.id"
        class="template-option flex cursor-pointer flex-col gap-0.5 rounded-lg border p-3 text-left transition-colors hover:bg-muted"
        :class="{ 'is-selected': model === t.id }"
      >
        <input v-model="model" class="sr-only" type="radio" :name="groupName" :value="t.id" />
        <span class="text-sm font-medium">{{ t.name }}</span>
        <span class="text-xs text-muted-foreground">{{ t.description }}</span>
      </label>
    </div>
    <div v-if="selected" class="rounded-lg bg-muted/60 p-3" aria-live="polite">
      <p class="mb-1.5 text-xs font-medium text-muted-foreground">Page types the agent will write</p>
      <ul class="flex flex-col gap-1">
        <li v-for="p in selected.pageTypes" :key="p.type" class="text-xs">
          <code class="rounded bg-background px-1 py-0.5 font-mono">{{ p.type }}</code>
          <span class="text-muted-foreground"> {{ p.use }}</span>
        </li>
      </ul>
    </div>
  </fieldset>
</template>

<style scoped>
.template-option.is-selected { border-color: var(--app-accent); background: var(--app-accent-soft); }
.template-option:has(input:focus-visible) { outline: 2px solid var(--app-accent); outline-offset: 2px; }
</style>
