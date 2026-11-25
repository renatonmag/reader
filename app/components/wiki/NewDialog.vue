<script setup lang="ts">
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

const open = defineModel<boolean>('open', { required: true })

const { templates, loadTemplates, create } = useWikis()
const name = ref('')
const template = ref('research')
const busy = ref(false)
const error = ref('')
const errorField = ref<string | undefined>()
const nameId = useId()

watch(open, async (isOpen) => {
  if (!isOpen) return
  name.value = ''
  template.value = 'research'
  error.value = ''
  errorField.value = undefined
  await loadTemplates().catch(() => (error.value = 'Could not load templates.'))
})

async function submit() {
  if (busy.value) return
  if (!name.value.trim()) {
    error.value = 'Give the wiki a name.'
    errorField.value = 'name'
    return
  }
  busy.value = true
  error.value = ''
  try {
    const wiki = await create(name.value, template.value)
    open.value = false
    await navigateTo(`/w/${wiki.slug}`)
  } catch (e) {
    error.value = apiErrorMessage(e, 'Could not create the wiki. Try again.')
    errorField.value = (e as { data?: { data?: { field?: string } } }).data?.data?.field
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-xl">
      <form class="flex flex-col gap-4" @submit.prevent="submit">
        <DialogHeader>
          <DialogTitle>New wiki</DialogTitle>
          <DialogDescription>Name it and pick a template. You can rename it later.</DialogDescription>
        </DialogHeader>

        <div class="flex flex-col gap-1.5">
          <Label :for="nameId">Name</Label>
          <Input
            :id="nameId"
            v-model="name"
            autofocus
            maxlength="80"
            autocomplete="off"
            placeholder="e.g. Rust async"
            :aria-invalid="errorField === 'name' || undefined"
          />
        </div>

        <WikiTemplatePicker v-if="templates.length" v-model="template" :templates="templates" />

        <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>

        <DialogFooter>
          <Button type="button" variant="outline" @click="open = false">Cancel</Button>
          <Button type="submit" :disabled="busy || !templates.length">
            {{ busy ? 'Creating…' : 'Create wiki' }}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>
