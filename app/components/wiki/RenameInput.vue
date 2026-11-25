<script setup lang="ts">
// Inline rename: Enter or blur saves, Escape cancels. The opener calls focus().
import { Input } from '@/components/ui/input'

const props = defineProps<{ wiki: { id: string; name: string } }>()
const emit = defineEmits<{ done: [slug?: string] }>()

const { rename } = useWikis()
const value = ref(props.wiki.name)
const error = ref('')
const busy = ref(false)
const input = ref<{ $el: HTMLInputElement }>()

/** Called by the menu that opened this field once it has closed (it holds focus until then). */
function focus() {
  const el = input.value?.$el
  el?.focus()
  el?.select()
}
defineExpose({ focus })

async function save() {
  if (busy.value) return
  const name = value.value.trim()
  if (!name || name === props.wiki.name) return emit('done')
  busy.value = true
  error.value = ''
  try {
    const w = await rename(props.wiki.id, name)
    emit('done', w.slug)
  } catch (e) {
    error.value = apiErrorMessage(e, 'Could not rename the wiki.')
    input.value?.$el.focus()
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="flex min-w-0 flex-col gap-1">
    <Input
      ref="input"
      v-model="value"
      maxlength="80"
      aria-label="Wiki name"
      :aria-invalid="!!error || undefined"
      :disabled="busy"
      @keydown.enter.prevent="save"
      @keydown.esc.prevent="emit('done')"
      @blur="!error && save()"
    />
    <p v-if="error" role="alert" class="text-xs text-destructive">{{ error }}</p>
  </div>
</template>
