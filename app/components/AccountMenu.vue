<script setup lang="ts">
import { BookOpenIcon, FileTextIcon, LogOutIcon, ShieldIcon, UserIcon } from '@lucide/vue'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { authClient } from '~/lib/auth-client'

/** `sidebar`: full-width row at the bottom of a column. `header`: compact, top right. */
const props = withDefaults(defineProps<{ placement?: 'sidebar' | 'header' }>(), { placement: 'sidebar' })

const session = authClient.useSession()
const email = computed(() => session.value.data?.user.email ?? '')

async function signOut(everywhere: boolean) {
  if (everywhere) {
    if (!confirm('Sign out of every device, including this one?')) return
    await authClient.revokeSessions()
  }
  await authClient.signOut()
  await navigateTo('/login', { replace: true })
}
</script>

<template>
  <DropdownMenu>
    <DropdownMenuTrigger as-child>
      <button class="account-menu__trigger" :class="`account-menu__trigger--${props.placement}`" :title="email" :aria-label="`Account: ${email}`">
        <UserIcon class="size-4 shrink-0" />
        <span class="account-menu__label truncate">{{ email || 'Account' }}</span>
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuContent
      :align="props.placement === 'header' ? 'end' : 'start'"
      :side="props.placement === 'header' ? 'bottom' : 'top'"
      class="w-56"
    >
      <DropdownMenuLabel class="truncate font-normal text-muted-foreground">{{ email }}</DropdownMenuLabel>
      <DropdownMenuSeparator />
      <DropdownMenuItem @select="navigateTo('/')">
        <BookOpenIcon class="size-4" /> Wikis
      </DropdownMenuItem>
      <DropdownMenuItem @select="navigateTo('/reader')">
        <FileTextIcon class="size-4" /> PDF reader (prototype)
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem @select="navigateTo('/settings/security')">
        <ShieldIcon class="size-4" /> Security
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem @select="signOut(false)">
        <LogOutIcon class="size-4" /> Sign out
      </DropdownMenuItem>
      <DropdownMenuItem variant="destructive" @select="signOut(true)">
        <LogOutIcon class="size-4" /> Sign out everywhere
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
</template>

<style scoped>
.account-menu__trigger {
  display: flex; align-items: center; gap: 8px; width: 100%;
  padding: 10px 14px; border: 0; border-top: 1px solid var(--app-border);
  background: transparent; color: var(--app-muted); font: inherit; font-size: 13px;
  cursor: pointer; text-align: left;
}
.account-menu__trigger:hover { color: var(--app-text); background: var(--app-panel); }
.account-menu__trigger--header {
  width: auto; max-width: 240px; padding: 6px 10px; border: 1px solid var(--app-border); border-radius: 8px;
}
@media (max-width: 639px) {
  .account-menu__trigger--header .account-menu__label { display: none; }
}
</style>
