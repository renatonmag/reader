import { createAuthClient } from 'better-auth/vue'
import { passkeyClient } from '@better-auth/passkey/client'

/** Better Auth on the same origin, at /api/auth. */
export const authClient = createAuthClient({
  plugins: [passkeyClient()],
})

/**
 * Where to go after signing in: only same-origin paths, so `?redirect=`
 * can't send the owner to another site.
 */
export function safeRedirect(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/')) return '/'
  if (value.startsWith('//') || value.startsWith('/\\')) return '/'
  return value
}
