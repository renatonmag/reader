<script setup lang="ts">
import { KeyRoundIcon } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { authClient, safeRedirect } from '~/lib/auth-client'

useHead({ title: 'Sign in · LLM Wiki' })

const route = useRoute()
const email = ref('')
const password = ref('')
const error = ref('')
const pending = ref<'password' | 'passkey' | null>(null)
const passkeySupported = ref(false)

const target = computed(() => safeRedirect(route.query.redirect))

/** Better Auth error → the one message the owner should see. */
function messageFor(err: { status?: number; code?: string; message?: string } | null) {
  if (!err) return ''
  if (err.status === 429) return 'Too many attempts. Wait a few minutes and try again.'
  if (err.status === 401 || err.code === 'INVALID_EMAIL_OR_PASSWORD') return 'Email or password is incorrect.'
  return err.message || 'Sign-in failed. Try again.'
}

async function done() {
  await navigateTo(target.value, { replace: true })
}

async function signInWithPassword() {
  error.value = ''
  pending.value = 'password'
  try {
    const { error: err } = await authClient.signIn.email({
      email: email.value.trim(),
      password: password.value,
      rememberMe: true,
    })
    if (err) {
      error.value = messageFor(err)
      return
    }
    await done()
  } finally {
    pending.value = null
  }
}

async function signInWithPasskey(autoFill = false) {
  if (!autoFill) {
    error.value = ''
    pending.value = 'passkey'
  }
  try {
    const res = await authClient.signIn.passkey({ autoFill })
    if (res?.error) {
      // Conditional UI is silent: the user just didn't pick a passkey.
      if (!autoFill) error.value = 'Passkey sign-in was cancelled or failed.'
      return
    }
    await done()
  } catch {
    if (!autoFill) error.value = 'Passkey sign-in was cancelled or failed.'
  } finally {
    if (!autoFill) pending.value = null
  }
}

onMounted(async () => {
  passkeySupported.value = typeof window.PublicKeyCredential === 'function'
  // Offer saved passkeys in the email field's autofill (conditional UI).
  const conditional = await window.PublicKeyCredential?.isConditionalMediationAvailable?.().catch(() => false)
  if (conditional) void signInWithPasskey(true)
})
</script>

<template>
  <main class="flex min-h-svh items-center justify-center bg-background px-4 py-10 text-foreground">
    <Card class="w-full max-w-sm">
      <CardHeader>
        <CardTitle class="text-xl">Sign in</CardTitle>
        <CardDescription>This workspace has a single owner.</CardDescription>
      </CardHeader>
      <CardContent class="flex flex-col gap-5">
        <form class="flex flex-col gap-4" novalidate @submit.prevent="signInWithPassword">
          <div class="flex flex-col gap-2">
            <Label for="email">Email</Label>
            <Input
              id="email"
              v-model="email"
              type="email"
              name="email"
              autocomplete="username webauthn"
              required
              autofocus
            />
          </div>
          <div class="flex flex-col gap-2">
            <Label for="password">Password</Label>
            <Input
              id="password"
              v-model="password"
              type="password"
              name="password"
              autocomplete="current-password webauthn"
              required
            />
          </div>
          <p
            v-if="error"
            id="login-error"
            role="alert"
            class="text-sm text-destructive"
          >
            {{ error }}
          </p>
          <Button type="submit" class="w-full" :disabled="!!pending || !email || !password">
            {{ pending === 'password' ? 'Signing in…' : 'Sign in' }}
          </Button>
        </form>

        <template v-if="passkeySupported">
          <div class="flex items-center gap-3 text-xs text-muted-foreground" aria-hidden="true">
            <span class="h-px flex-1 bg-border" /> or <span class="h-px flex-1 bg-border" />
          </div>
          <Button variant="outline" class="w-full" :disabled="!!pending" @click="signInWithPasskey()">
            <KeyRoundIcon class="size-4" />
            {{ pending === 'passkey' ? 'Waiting for passkey…' : 'Sign in with passkey' }}
          </Button>
        </template>
      </CardContent>
    </Card>
  </main>
</template>
