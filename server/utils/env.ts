// Plain process.env access (no Nitro auto-imports), so the owner CLI in
// scripts/ can import the same auth setup as the server.

const REQUIRED = ['DATABASE_URL', 'BETTER_AUTH_SECRET', 'BETTER_AUTH_URL', 'OWNER_EMAIL'] as const

export type RequiredEnv = Record<(typeof REQUIRED)[number], string>

/** Reads the env vars F1 needs and fails with one message listing every missing one. */
export function readAuthEnv(): RequiredEnv & { trustProxy: boolean } {
  const missing = REQUIRED.filter((k) => !process.env[k]?.trim())
  if (missing.length) {
    throw new Error(
      `[auth] Missing required env vars: ${missing.join(', ')}. See .env.example.`,
    )
  }
  const env = Object.fromEntries(REQUIRED.map((k) => [k, process.env[k]!.trim()])) as RequiredEnv
  if (env.BETTER_AUTH_SECRET.length < 32) {
    throw new Error('[auth] BETTER_AUTH_SECRET must be at least 32 characters.')
  }
  return { ...env, trustProxy: process.env.TRUST_PROXY === '1' }
}
