// Creates the single owner account, or resets its password.
//
//   npm run auth:owner                      # create OWNER_EMAIL's account
//   npm run auth:owner -- --reset-password  # new password, signs out every device
//   npm run auth:owner -- --name "Ada"      # display name (default: part before @)
//
// Sign-up is disabled in the app, so this writes through Better Auth's internal
// adapter, the same calls its sign-up route makes. The allowlist hook in
// server/utils/auth.ts still runs.
import { parseArgs } from 'node:util'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { getAuth } from '../server/utils/auth'
import { closePool } from '../server/utils/db'
import { readAuthEnv } from '../server/utils/env'

const { values } = parseArgs({
  options: {
    'reset-password': { type: 'boolean', default: false },
    name: { type: 'string' },
  },
})

const MIN = 12

async function main() {
  const email = readAuthEnv().OWNER_EMAIL.toLowerCase()
  const ctx = await getAuth().$context
  const existing = await ctx.internalAdapter.findUserByEmail(email, { includeAccounts: true })

  if (existing && !values['reset-password']) {
    fail(`Owner ${email} already exists. Use --reset-password to change the password.`)
  }
  if (!existing && values['reset-password']) {
    fail(`No owner ${email} yet. Run without --reset-password to create it.`)
  }
  if (!existing) {
    const others = await ctx.adapter.count({ model: 'user' })
    if (others > 0) fail('A different user already exists; this app allows only one. Check OWNER_EMAIL.')
  }

  const password = await askPassword()
  const hash = await ctx.password.hash(password)

  if (existing) {
    const credential = existing.accounts.find((a) => a.providerId === 'credential')
    if (credential) await ctx.internalAdapter.updatePassword(existing.user.id, hash)
    else await linkCredential(ctx, existing.user.id, hash)
    await ctx.internalAdapter.deleteUserSessions(existing.user.id)
    console.log(`Password reset for ${email}. Every device has been signed out.`)
    return
  }

  const user = await ctx.internalAdapter.createUser({
    email,
    name: values.name ?? email.split('@')[0]!,
    emailVerified: true,
  })
  if (!user) fail('Could not create the owner (blocked by the allowlist hook?).')
  await linkCredential(ctx, user.id, hash)
  console.log(`Owner ${email} created. Sign in at ${readAuthEnv().BETTER_AUTH_URL}/login`)
}

async function linkCredential(ctx: Awaited<ReturnType<typeof getAuth>['$context']>, userId: string, hash: string) {
  await ctx.internalAdapter.linkAccount({ userId, providerId: 'credential', accountId: userId, password: hash })
}

/** Reads the password twice without echoing it, or once from stdin when piped. */
async function askPassword() {
  if (!process.stdin.isTTY) {
    const chunks: Buffer[] = []
    for await (const c of process.stdin) chunks.push(c as Buffer)
    const pw = Buffer.concat(chunks).toString('utf8').split(/\r?\n/)[0] ?? ''
    return check(pw)
  }
  let muted = false
  const out = new Writable({
    write(chunk, _enc, cb) {
      if (!muted) process.stdout.write(chunk)
      cb()
    },
  })
  const rl = createInterface({ input: process.stdin, output: out, terminal: true })
  const ask = async (q: string) => {
    process.stdout.write(q)
    muted = true
    const answer = await rl.question('')
    muted = false
    process.stdout.write('\n')
    return answer
  }
  try {
    const pw = check(await ask(`Password (min ${MIN} chars): `))
    if ((await ask('Repeat password: ')) !== pw) fail('Passwords do not match.')
    return pw
  } finally {
    rl.close()
  }
}

function check(pw: string) {
  if (pw.length < MIN) fail(`Password must be at least ${MIN} characters.`)
  return pw
}

function fail(msg: string): never {
  console.error(msg)
  process.exit(1)
}

try {
  await main()
} finally {
  await closePool()
}
