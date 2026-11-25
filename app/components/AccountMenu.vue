<script setup lang="ts">
import { LogOutIcon, ShieldIcon, UserIcon } from '@lucide/vue'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { authClient } from '~/lib/auth-client'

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
      <button class="account-menu__trigger" :title="email">
        <UserIcon class="size-4 shrink-0" />
        <span class="truncate">{{ email || 'Account' }}</span>
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" side="top" class="w-56">
      <DropdownMenuLabel class="truncate font-normal text-muted-foreground">{{ email }}</DropdownMenuLabel>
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
</style>
