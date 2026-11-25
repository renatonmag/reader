<script setup lang="ts">
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

const props = defineProps<{ wiki: { id: string; name: string } | null }>()
const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ deleted: [] }>()

const { remove } = useWikis()
const typed = ref('')
const busy = ref(false)
const error = ref('')
const inputId = useId()

watch(open, (isOpen) => {
  if (isOpen) {
    typed.value = ''
    error.value = ''
  }
})

const matches = computed(() => !!props.wiki && typed.value.trim() === props.wiki.name)

async function submit() {
  if (!props.wiki || !matches.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await remove(props.wiki.id, typed.value)
    open.value = false
    emit('deleted')
  } catch (e) {
    error.value = apiErrorMessage(e, 'Could not delete the wiki. Try again.')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="sm:max-w-md">
      <form class="flex flex-col gap-4" @submit.prevent="submit">
        <DialogHeader>
          <DialogTitle>Delete wiki</DialogTitle>
          <DialogDescription>
            This removes <strong class="text-foreground">{{ wiki?.name }}</strong> and all its sources and pages.
            It can be restored from the server for 30 days.
          </DialogDescription>
        </DialogHeader>
        <div class="flex flex-col gap-1.5">
          <Label :for="inputId">Type the wiki's name to confirm</Label>
          <Input :id="inputId" v-model="typed" autocomplete="off" autofocus :placeholder="wiki?.name" />
        </div>
        <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
        <DialogFooter>
          <Button type="button" variant="outline" @click="open = false">Cancel</Button>
          <Button type="submit" variant="destructive" :disabled="!matches || busy">
            {{ busy ? 'Deleting…' : 'Delete wiki' }}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>
