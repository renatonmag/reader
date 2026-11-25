import { authClient, safeRedirect } from '~/lib/auth-client'

/**
 * UX only: sends a signed-out visitor to /login (and a signed-in one away
 * from it). The server middleware is what actually protects /api.
 */
export default defineNuxtRouteMiddleware(async (to) => {
  const { data } = await authClient.getSession()
  const signedIn = !!data?.session
  if (to.path === '/login') {
    if (signedIn) return navigateTo(safeRedirect(to.query.redirect))
    return
  }
  if (!signedIn) {
    return navigateTo({ path: '/login', query: to.fullPath === '/' ? {} : { redirect: to.fullPath } })
  }
})
