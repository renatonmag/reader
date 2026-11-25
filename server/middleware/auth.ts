import { getAuth, type Auth } from '../utils/auth'

type Session = NonNullable<Awaited<ReturnType<Auth['api']['getSession']>>>

declare module 'h3' {
  interface H3EventContext {
    session?: Session['session']
    user?: Session['user']
  }
}

/**
 * The real access boundary: every /api route except Better Auth's own needs
 * the owner's session. Page routes are the SPA shell; the client redirects.
 */
export default defineEventHandler(async (event) => {
  const path = event.path.split('?')[0]!
  if (!path.startsWith('/api/') || path.startsWith('/api/auth/')) return

  const result = await getAuth().api.getSession({ headers: event.headers })
  if (!result) {
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized', data: { error: 'unauthorized' } })
  }
  event.context.session = result.session
  event.context.user = result.user
})
