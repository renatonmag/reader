import { betterAuth } from 'better-auth'
import { passkey } from '@better-auth/passkey'
import { getPool } from './db'
import { readAuthEnv } from './env'

/** Header the auth route sets from the socket address; clients can't spoof it. */
export const CLIENT_IP_HEADER = 'x-wiki-client-ip'

function createAuth() {
  const env = readAuthEnv()
  const ownerEmail = env.OWNER_EMAIL.toLowerCase()
  return betterAuth({
    appName: 'LLM Wiki',
    database: getPool(env.DATABASE_URL),
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [env.BETTER_AUTH_URL],
    emailAndPassword: {
      enabled: true,
      // Single user: the owner is created by `npm run auth:owner`, never by sign-up.
      disableSignUp: true,
      minPasswordLength: 12,
      // A reset (CLI) signs out every device.
      revokeSessionsOnPasswordReset: true,
    },
    session: {
      expiresIn: 60 * 60 * 24 * 30,
      updateAge: 60 * 60 * 24,
      cookieCache: { enabled: true, maxAge: 5 * 60 },
    },
    rateLimit: {
      // On in dev too, so the limits get exercised before they matter.
      enabled: true,
      storage: 'database',
      customRules: {
        '/sign-in/*': { window: 15 * 60, max: 5 },
      },
    },
    advanced: {
      useSecureCookies: env.BETTER_AUTH_URL.startsWith('https://'),
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
    },
    databaseHooks: {
      user: {
        create: {
          // Second line of defense behind disableSignUp: only the owner may exist.
          before: async (user) => {
            if (user.email.toLowerCase() !== ownerEmail) return false
          },
        },
      },
    },
    plugins: [
      passkey({
        rpID: new URL(env.BETTER_AUTH_URL).hostname,
        rpName: 'LLM Wiki',
        origin: new URL(env.BETTER_AUTH_URL).origin,
      }),
    ],
  })
}

export type Auth = ReturnType<typeof createAuth>

let instance: Auth | undefined

/** The Better Auth instance, created on first use (env is checked then). */
export function getAuth(): Auth {
  instance ??= createAuth()
  return instance
}
