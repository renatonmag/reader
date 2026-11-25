<script setup lang="ts">
import { EllipsisIcon, PencilIcon, TrashIcon } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { WikiSummary } from '~~/shared/types'

const props = defineProps<{ wiki: WikiSummary }>()
const emit = defineEmits<{ delete: [wiki: WikiSummary] }>()

const { templateName } = useWikis()
const renaming = ref(false)

const renameInput = ref<{ focus(): void }>()

/** The menu would return focus to its trigger; send it to the rename field instead. */
function focusRename(e: Event) {
  if (!renaming.value) return
  e.preventDefault()
  nextTick(() => renameInput.value?.focus())
}

const updated = computed(() => {
  const d = new Date(props.wiki.updatedAt)
  const days = Math.floor((Date.now() - d.getTime()) / 86_400_000)
  if (days < 1) return `today, ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
  if (days < 7) return `${days} day${days === 1 ? '' : 's'} ago`
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })
})

const pages = computed(() =>
  props.wiki.pageCount === null ? '' : `${props.wiki.pageCount} page${props.wiki.pageCount === 1 ? '' : 's'}`,
)
</script>

<template>
  <article class="wiki-card relative flex flex-col gap-2 rounded-xl border bg-card p-4 text-card-foreground">
    <div class="flex items-start gap-2">
      <WikiRenameInput ref="renameInput" v-if="renaming" class="flex-1" :wiki="wiki" @done="renaming = false" />
      <h2 v-else class="min-w-0 flex-1 truncate text-base font-semibold">
        <NuxtLink :to="`/w/${wiki.slug}`" class="wiki-card__link">{{ wiki.name }}</NuxtLink>
      </h2>
      <DropdownMenu>
        <DropdownMenuTrigger as-child>
          <Button variant="ghost" size="icon-sm" class="relative z-10 -mr-1 -mt-1" :aria-label="`Actions for ${wiki.name}`">
            <EllipsisIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" class="w-40" @close-auto-focus="focusRename">
          <DropdownMenuItem @select="renaming = true"><PencilIcon class="size-4" /> Rename</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" @select="emit('delete', wiki)">
            <TrashIcon class="size-4" /> Delete…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    <p class="text-xs text-muted-foreground">
      {{ templateName(wiki.template) }}<template v-if="pages"> · {{ pages }}</template> · Updated {{ updated }}
    </p>
  </article>
</template>

<style scoped>
/* The whole card is clickable through the title link's stretched hit area. */
.wiki-card__link::after { content: ''; position: absolute; inset: 0; border-radius: inherit; }
.wiki-card__link:focus-visible { outline: none; }
.wiki-card:has(.wiki-card__link:focus-visible) { outline: 2px solid var(--app-accent); outline-offset: 2px; }
.wiki-card:hover { border-color: color-mix(in srgb, var(--app-accent) 40%, var(--app-border)); }
</style>
