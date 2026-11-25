# PRD: F1 Single-User Login (Better Auth + Supabase)

Nov 25, 2026 · @Renato Magalhães · Parent: [PRD LLM Wiki Agent](./PRD%20LLM%20Wiki%20Agent.md) · Priority: P0

## Overview

F1 puts the whole app behind a login that only one person, the owner, can pass. There is no sign-up page. Today every page and `/api/chat` are open to anyone who can reach the server. Before the app goes on a public VPS (and before F2–F12 store real wikis), every route and API call has to require the owner's session.

**Stack decision.** [Better Auth](https://www.better-auth.com) handles authentication: sessions, password hashing, passkeys, rate limiting. **Supabase is used as the Postgres host only.** Supabase Auth, the Data API (PostgREST) and the anon key are not used by the app. The Nitro server is the only database client. One Postgres then holds auth tables and, later, wiki metadata and the pg-boss queue (see parent PRD, *Tech stack*). The browser never talks to Supabase directly.

| Concern | Owner |
| --- | --- |
| Identity, sessions, cookies, password hashing, passkeys, auth rate limits | Better Auth (runs inside Nitro) |
| Storage of auth tables and future app tables | Supabase Postgres |
| Schema migrations | Supabase CLI (`supabase/migrations/`), with Better Auth's SQL generated into it |
| Route and API protection | Nuxt route middleware (client) + Nitro server middleware (server) |

## Goals and non-goals

**Goals**

1. Only the owner can open the app or call any `/api/*` route other than `/api/auth/*`.
2. The owner signs in with email + password. Once signed in, they can add a passkey and use it from then on.
3. A session lasts 30 days on a device and survives server restarts.
4. Brute-force attempts are throttled and logged.
5. No new paid infrastructure: Supabase free tier (or a local Supabase in dev).

**Non-goals**

- Sign-up, invitations, teams, roles (F22).
- Email delivery: no verification emails and no "forgot password" email. Recovery is a CLI script.
- Social / OAuth login.
- 2FA via TOTP. A passkey counts as the strong factor for v1.
- Supabase Auth, Supabase client SDK in the browser, or RLS policies keyed on `auth.uid()`.
- Moving existing chats/bundles from `localStorage`/IndexedDB into Postgres (comes with F2).

## User stories

| # | As the owner I want to… | So that… |
| --- | --- | --- |
| U1 | open the app URL and be sent to a login page if I'm not signed in | strangers see nothing |
| U2 | sign in with my email and password | I can use the app from any browser |
| U3 | register a passkey after signing in, and sign in with it next time | I don't type a password on my phone |
| U4 | stay signed in for weeks on my own devices | logging in isn't a daily chore |
| U5 | sign out, or sign out every other device | I can recover from a lost laptop |
| U6 | reset my password from the server shell | I'm never locked out, and nobody needs an email flow |
| U7 | be redirected back to the page I was trying to open after I log in | deep links still work |

## Key flows

**First-time setup (once, by the owner, on the server)**

1. Set env vars (see *Configuration*), run migrations.
2. Run `npm run auth:create-owner -- --email me@example.com`, which asks for a password and creates the single user.
3. Running it again fails with "owner already exists" unless `--reset-password` is passed.

**Sign in**

1. Unauthenticated visit to any page → client middleware redirects to `/login?redirect=<path>`.
2. `/login` shows email + password, plus **Sign in with passkey** if the browser supports WebAuthn. Passkey autofill (conditional UI) is on.
3. Success → redirect to `redirect` (same-origin paths only) or `/`.
4. Failure → one generic "Email or password is incorrect". After the rate limit trips: "Too many attempts, try again in N minutes."

**Add a passkey**

1. Settings → Security → **Add passkey** → browser prompt → passkey listed with name and creation date.
2. The owner can rename or delete passkeys. The password can't be removed, so the CLI reset always works as a fallback.

**Sign out**

- Header menu → **Sign out** (this device) or **Sign out everywhere** (revokes all sessions).

## Functional requirements

| ID | Requirement | Priority |
| --- | --- | --- |
| F1.1 | Better Auth mounted at `/api/auth/*` via a Nitro catch-all route | P0 |
| F1.2 | Email + password sign-in; `disableSignUp: true` | P0 |
| F1.3 | Owner allowlist: a `databaseHooks.user.create.before` hook rejects any email other than `OWNER_EMAIL`, so a misconfiguration can't create a second user | P0 |
| F1.4 | CLI script to create the owner and reset their password | P0 |
| F1.5 | Server middleware: every `/api/**` request except `/api/auth/**` without a valid session returns `401`, and the session is exposed as `event.context.session` / `event.context.user` | P0 |
| F1.6 | Client global route middleware: redirect to `/login` when there is no session; redirect `/login` → `/` when there is one | P0 |
| F1.7 | Login page built with shadcn-vue (`Card`, `Input`, `Label`, `Button`), responsive to 375 px, WCAG 2.1 AA | P0 |
| F1.8 | Sessions in Postgres; 30-day expiry, sliding refresh every 24 h; cookie cache 5 min to avoid a DB hit per request | P0 |
| F1.9 | Rate limiting on `/sign-in/*`: 5 attempts per 15 min per IP, stored in the database so it survives restarts | P0 |
| F1.10 | Sign out, and sign out of all sessions | P0 |
| F1.11 | Passkey plugin: register, list, rename, delete, sign in (incl. conditional UI) | P1 (ships in F1 if under ~1 day) |
| F1.12 | Security settings page: active sessions list (device, last seen), revoke one | P1 |
| F1.13 | Auth events (sign-in success/failure, passkey added, session revoked) written to structured logs | P1 |

## Technical design

### Packages

- `better-auth` (server + `better-auth/vue` client).
- `@better-auth/passkey` (or the passkey plugin path for the installed Better Auth version) for F1.11.
- `pg` for the Postgres connection pool, which Better Auth's Kysely adapter accepts directly.
- `supabase` CLI as a dev dependency, for local Postgres and migrations.

### File layout

| Path | Purpose |
| --- | --- |
| `server/utils/db.ts` | Single `pg.Pool` from `DATABASE_URL`, shared with future app tables and pg-boss |
| `server/utils/auth.ts` | `betterAuth({...})` instance (config below) |
| `server/api/auth/[...all].ts` | `export default defineEventHandler(e => auth.handler(toWebRequest(e)))` |
| `server/middleware/auth.ts` | Resolves the session via `auth.api.getSession({ headers })`; 401 for protected `/api/**` |
| `app/lib/auth-client.ts` | `createAuthClient({ plugins: [passkeyClient()] })` from `better-auth/vue` |
| `app/middleware/auth.global.ts` | Client redirect logic (F1.6) |
| `app/pages/login.vue` | Login UI |
| `app/pages/index.vue` | Current `app.vue` content moves here |
| `app/app.vue` | Becomes `<NuxtPage />` plus the header (user menu, sign out) |
| `app/pages/settings/security.vue` | Passkeys + sessions (F1.11, F1.12) |
| `scripts/auth-owner.ts` | F1.4 CLI (run with `tsx`) |
| `supabase/migrations/<ts>_better_auth.sql` | Generated by `npx @better-auth/cli generate`, committed |

Because the app uses `pages/` for the first time, `app.vue` must stop being the whole UI. This is the one structural change outside auth.

### Better Auth configuration (sketch)

```ts
export const auth = betterAuth({
  database: pool,                       // server/utils/db.ts
  baseURL: process.env.BETTER_AUTH_URL,
  secret: process.env.BETTER_AUTH_SECRET,
  trustedOrigins: [process.env.BETTER_AUTH_URL!],
  emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 12 },
  session: {
    expiresIn: 60 * 60 * 24 * 30,
    updateAge: 60 * 60 * 24,
    cookieCache: { enabled: true, maxAge: 5 * 60 },
  },
  rateLimit: {
    enabled: true,
    storage: 'database',
    customRules: { '/sign-in/*': { window: 15 * 60, max: 5 } },
  },
  advanced: { useSecureCookies: process.env.NODE_ENV === 'production' },
  databaseHooks: {
    user: { create: { before: async (u) => {
      if (u.email.toLowerCase() !== process.env.OWNER_EMAIL!.toLowerCase()) return false
    } } },
  },
  plugins: [passkey({ rpID: new URL(process.env.BETTER_AUTH_URL!).hostname, rpName: 'LLM Wiki' })],
})
```

**Creating the owner with sign-up disabled.** Check during implementation whether `auth.api.signUpEmail` called from the server still respects `disableSignUp`. If it does, the CLI either turns sign-up on only in a script-local auth instance, or writes through `(await auth.$context).internalAdapter` with `password.hash`. The allowlist hook (F1.3) still applies on both paths.

### Supabase setup

- **Connection.** The Nitro server is a long-lived Node process, so use the **direct connection or the Supavisor session pooler (port 5432)**, not the transaction pooler (6543). pg-boss later needs `LISTEN/NOTIFY` and session-level features too. Pool size ≤ 5.
- **Schema.** Better Auth tables (`user`, `session`, `account`, `verification`, `passkey`, `rateLimit`) go in a dedicated `app` schema (search path on the connection string). That keeps them apart from Supabase's own `auth` schema, which has nothing to do with Better Auth.
- **Lock down the Data API.** Enable RLS on every Better Auth table with **no policies**, and revoke `anon`/`authenticated` privileges on schema `app`. Even if the anon key leaks, PostgREST can't read sessions or password hashes. Also leave `app` off the Data API's exposed schemas in project settings.
- **IDs.** Better Auth user IDs are `text`. Future tables (`wikis.owner_id`) reference `app."user"(id)` as `text`.
- **Local dev.** `supabase start` runs Postgres in Docker. `DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres?options=-c%20search_path%3Dapp`.

### Protecting the server

- `server/middleware/auth.ts` runs on every request. For paths under `/api/` (except `/api/auth/`), a missing session returns `401 { error: 'unauthorized' }`. This covers the existing `server/api/chat.post.ts` with no change to the route itself.
- Future agent-worker endpoints and SSE run streams (F6) inherit the same middleware. SSE connections check the session when they open.
- The app is `ssr: false`, so the server only serves the SPA shell and the API. Client redirects are for UX; the server middleware is the real boundary.

### Configuration

| Env var | Example | Notes |
| --- | --- | --- |
| `DATABASE_URL` | Supabase session pooler URI with `search_path=app` | Secret |
| `BETTER_AUTH_SECRET` | 32+ random bytes, base64 | Secret; rotating it signs everyone out |
| `BETTER_AUTH_URL` | `https://wiki.example.com` / `http://localhost:3000` | Also the passkey RP ID source |
| `OWNER_EMAIL` | the owner's address | Used by allowlist hook and CLI |

All four are required at boot. The server fails fast with a clear message if one is missing. `.env` is already gitignored. Add `.env.example`.

## Security considerations

| Threat | Mitigation |
| --- | --- |
| Password brute force | 5 attempts / 15 min / IP (DB-backed); min length 12; scrypt hashing (Better Auth default); generic error messages |
| Second account created by a bug or misconfig | `disableSignUp` + allowlist hook + CLI refuses if a user exists |
| Session theft via XSS | httpOnly, `Secure`, `SameSite=Lax` cookies; existing markdown sanitizing plan (parent PRD) |
| CSRF | Better Auth origin check against `trustedOrigins`; state-changing app routes are POST with JSON bodies |
| Open redirect after login | `redirect` accepted only if it starts with `/` and not `//` |
| Leaked Supabase anon key | Not used by the app; RLS on with no policies; `app` schema not exposed |
| DB credentials in the agent sandbox | `DATABASE_URL` never passed to the sandbox (parent PRD: empty environment) |
| Lockout (lost password, no email) | `npm run auth:create-owner -- --reset-password` on the server; revokes all sessions on reset |
| IP spoofing defeating rate limit | Behind a proxy, set Better Auth's `advanced.ipAddress.ipAddressHeaders` to the proxy's header only |

## Acceptance criteria

1. With no session, `GET /` redirects to `/login`, and `POST /api/chat` returns `401`.
2. `POST /api/auth/sign-up/email` returns an error, and no row is added to `app."user"`.
3. The CLI creates exactly one owner. A second run without `--reset-password` exits non-zero.
4. Correct credentials sign in and land on the `redirect` target. `POST /api/chat` then streams normally.
5. The 6th wrong password within 15 minutes is rejected with a rate-limit response, even after a server restart.
6. After **Sign out everywhere**, a second browser's session gets `401` on its next API call (within the 5-minute cookie cache window at most).
7. With the anon key, `select * from app.session` through the Supabase REST API returns nothing or an error.
8. (F1.11) A registered passkey signs in on Chrome and Safari, and deleting it stops it from working.
9. The login page passes axe with no serious violations and works at 375 px width.

## Test plan

- **Integration (Vitest + `@nuxt/test-utils`, against a local Supabase):** criteria 1–6 as API-level tests using `fetch` with cookies.
- **Manual:** passkey on desktop Chrome, iOS Safari, Android Chrome; deploy smoke test over HTTPS (passkeys require a secure context; `localhost` is allowed in dev).
- **Security check:** run criterion 7 against the hosted project after every migration.

## Rollout

1. Local: `supabase start`, migrations, CLI owner, build F1.1–F1.10.
2. Create the hosted Supabase project (free tier, closest region to the VPS), apply migrations with `supabase db push`, lock down the Data API.
3. Deploy with env vars and create the owner on the server.
4. Add passkey (F1.11) and the sessions page (F1.12) as a follow-up if they didn't fit.

Estimate: 1.5–2.5 days for P0, plus about 1 day for P1.

## Open questions

- [ ] Do we want a first-run web setup screen (shown only when no user exists, guarded by a one-time token printed to the server log) instead of the CLI? The CLI is simpler and has no exposed window. Recommended: CLI.
- [ ] Will Supabase Storage replace Cloudflare R2 for `raw/` files? If so, it is also accessed server-side with the service-role key, never from the browser.
- [ ] Do we keep `localStorage` chats per device after login, or wipe them on sign-out? This decides whether a shared computer leaks chat history. Recommended: wipe on sign-out until F2 moves them server-side.
- [ ] Do we need passkey-only mode (no password) later? It's possible, but only if recovery stays CLI-based.
