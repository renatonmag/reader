<script setup lang="ts">
import { PlusIcon, XIcon } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import type { WikiSummary } from '~~/shared/types'

useHead({ title: 'Wikis · LLM Wiki' })

const { wikis, loaded, flash, refresh, loadTemplates } = useWikis()
const creating = ref(false)
const deleting = ref<WikiSummary | null>(null)
const deleteOpen = ref(false)
const error = ref('')

onMounted(() => {
  Promise.all([refresh(), loadTemplates()]).catch(() => (error.value = 'Could not load your wikis.'))
})

function askDelete(w: WikiSummary) {
  deleting.value = w
  deleteOpen.value = true
}
</script>

<template>
  <div class="min-h-svh bg-background text-foreground">
    <header class="mx-auto flex max-w-5xl items-center gap-3 px-4 py-4">
      <h1 class="flex-1 truncate text-lg font-semibold">LLM Wiki</h1>
      <Button v-if="wikis.length" @click="creating = true"><PlusIcon /> New wiki</Button>
      <AccountMenu placement="header" />
    </header>

    <main class="mx-auto flex max-w-5xl flex-col gap-4 px-4 pb-12">
      <div
        v-if="flash"
        role="status"
        class="flex items-start gap-2 rounded-lg border bg-muted/60 px-3 py-2 text-sm"
      >
        <span class="flex-1">{{ flash }}</span>
        <button class="text-muted-foreground hover:text-foreground" aria-label="Dismiss" @click="flash = ''">
          <XIcon class="size-4" />
        </button>
      </div>

      <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>

      <div v-if="!loaded && !error" class="text-sm text-muted-foreground">Loading…</div>

      <section
        v-else-if="loaded && !wikis.length"
        class="mx-auto mt-16 flex max-w-md flex-col items-center gap-3 text-center"
      >
        <h2 class="text-xl font-semibold">Start your first wiki</h2>
        <p class="text-sm text-muted-foreground">
          A wiki is a set of linked pages the agent writes from your sources and keeps current. Pick a template to tell it
          what kind of pages to write.
        </p>
        <Button size="lg" @click="creating = true"><PlusIcon /> New wiki</Button>
      </section>

      <ul v-else class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <li v-for="w in wikis" :key="w.id">
          <WikiCard :wiki="w" @delete="askDelete" />
        </li>
      </ul>
    </main>

    <WikiNewDialog v-model:open="creating" />
    <WikiDeleteDialog v-model:open="deleteOpen" :wiki="deleting" />
  </div>
</template>
