<script setup lang="ts">
import { ArrowLeftIcon, KeyRoundIcon, MonitorIcon, PencilIcon, TrashIcon } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { authClient } from '~/lib/auth-client'

useHead({ title: 'Security · LLM Wiki' })

interface Passkey { id: string; name?: string | null; createdAt?: string | Date | null; deviceType: string }
interface SessionRow { id: string; token: string; userAgent?: string | null; ipAddress?: string | null; updatedAt: string | Date; createdAt: string | Date }

const session = authClient.useSession()
const passkeys = ref<Passkey[]>([])
const sessions = ref<SessionRow[]>([])
const error = ref('')
const busy = ref(false)
const passkeySupported = ref(false)

const currentToken = computed(() => session.value.data?.session.token)

async function load() {
  const [pk, ss] = await Promise.all([authClient.passkey.listUserPasskeys(), authClient.listSessions()])
  passkeys.value = (pk.data ?? []) as Passkey[]
  sessions.value = ((ss.data ?? []) as SessionRow[]).sort(
    (a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt),
  )
}

async function run(fn: () => Promise<{ error?: { message?: string } | null } | undefined | void>, failMsg: string) {
  error.value = ''
  busy.value = true
  try {
    const res = await fn()
    if (res && res.error) error.value = res.error.message || failMsg
    await load()
  } catch {
    error.value = failMsg
  } finally {
    busy.value = false
  }
}

function addPasskey() {
  const name = prompt('Name this passkey (e.g. "MacBook Touch ID"):', '')?.trim()
  if (name === undefined) return
  return run(() => authClient.passkey.addPasskey({ name: name || undefined }), 'Could not add the passkey.')
}

function renamePasskey(pk: Passkey) {
  const name = prompt('New name:', pk.name ?? '')?.trim()
  if (!name) return
  return run(() => authClient.passkey.updatePasskey({ id: pk.id, name }), 'Could not rename the passkey.')
}

function deletePasskey(pk: Passkey) {
  if (!confirm(`Delete passkey "${pk.name || 'Unnamed'}"? It will stop working for sign-in.`)) return
  return run(() => authClient.passkey.deletePasskey({ id: pk.id }), 'Could not delete the passkey.')
}

function revoke(s: SessionRow) {
  return run(() => authClient.revokeSession({ token: s.token }), 'Could not sign that device out.')
}

function revokeOthers() {
  return run(() => authClient.revokeOtherSessions(), 'Could not sign other devices out.')
}

const fmt = (d?: string | Date | null) =>
  d ? new Date(d).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—'

/** "Chrome on macOS" from a user agent, good enough to tell devices apart. */
function device(ua?: string | null) {
  if (!ua) return 'Unknown device'
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser'
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'unknown OS'
  return `${browser} on ${os}`
}

onMounted(() => {
  passkeySupported.value = typeof window.PublicKeyCredential === 'function'
  load().catch(() => (error.value = 'Could not load security settings.'))
})
</script>

<template>
  <main class="min-h-svh bg-background px-4 py-8 text-foreground">
    <div class="mx-auto flex max-w-2xl flex-col gap-6">
      <div class="flex items-center gap-3">
        <Button variant="ghost" size="sm" as-child>
          <NuxtLink to="/"><ArrowLeftIcon class="size-4" /> Back</NuxtLink>
        </Button>
        <h1 class="text-xl font-semibold">Security</h1>
      </div>

      <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>

      <Card>
        <CardHeader>
          <CardTitle>Passkeys</CardTitle>
          <CardDescription>
            Sign in with Touch ID, Face ID, Windows Hello or a security key. Your password keeps working as a fallback.
          </CardDescription>
        </CardHeader>
        <CardContent class="flex flex-col gap-3">
          <ul v-if="passkeys.length" class="flex flex-col divide-y rounded-lg border">
            <li v-for="pk in passkeys" :key="pk.id" class="flex items-center gap-3 px-3 py-2">
              <KeyRoundIcon class="size-4 shrink-0 text-muted-foreground" />
              <div class="min-w-0 flex-1">
                <div class="truncate text-sm font-medium">{{ pk.name || 'Unnamed passkey' }}</div>
                <div class="text-xs text-muted-foreground">Added {{ fmt(pk.createdAt) }}</div>
              </div>
              <Button variant="ghost" size="icon-sm" :disabled="busy" :aria-label="`Rename ${pk.name || 'passkey'}`" @click="renamePasskey(pk)">
                <PencilIcon class="size-4" />
              </Button>
              <Button variant="ghost" size="icon-sm" :disabled="busy" :aria-label="`Delete ${pk.name || 'passkey'}`" @click="deletePasskey(pk)">
                <TrashIcon class="size-4" />
              </Button>
            </li>
          </ul>
          <p v-else class="text-sm text-muted-foreground">No passkeys yet.</p>
          <div>
            <Button :disabled="busy || !passkeySupported" @click="addPasskey">Add passkey</Button>
            <p v-if="!passkeySupported" class="mt-2 text-xs text-muted-foreground">This browser doesn't support passkeys.</p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Signed-in devices</CardTitle>
          <CardDescription>Sessions last 30 days. A signed-out device may keep working for up to 5 minutes.</CardDescription>
        </CardHeader>
        <CardContent class="flex flex-col gap-3">
          <ul class="flex flex-col divide-y rounded-lg border">
            <li v-for="s in sessions" :key="s.id" class="flex items-center gap-3 px-3 py-2">
              <MonitorIcon class="size-4 shrink-0 text-muted-foreground" />
              <div class="min-w-0 flex-1">
                <div class="truncate text-sm font-medium">
                  {{ device(s.userAgent) }}
                  <span v-if="s.token === currentToken" class="ml-1 text-xs font-normal text-muted-foreground">(this device)</span>
                </div>
                <div class="text-xs text-muted-foreground">
                  Last active {{ fmt(s.updatedAt) }}<template v-if="s.ipAddress"> · {{ s.ipAddress }}</template>
                </div>
              </div>
              <Button v-if="s.token !== currentToken" variant="outline" size="sm" :disabled="busy" @click="revoke(s)">
                Sign out
              </Button>
            </li>
          </ul>
          <div>
            <Button variant="outline" :disabled="busy || sessions.length < 2" @click="revokeOthers">
              Sign out all other devices
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  </main>
</template>
