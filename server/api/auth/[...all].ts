import { CLIENT_IP_HEADER, getAuth } from '../../utils/auth'

/** Every Better Auth endpoint (sign-in, sign-out, session, passkeys…). */
export default defineEventHandler((event) => {
  const req = toWebRequest(event)
  const headers = new Headers(req.headers)
  // Rate limits key on this. Overwritten every time, so a client can't pick
  // its own bucket; X-Forwarded-For is trusted only behind a proxy.
  const ip = getRequestIP(event, { xForwardedFor: getAuthTrustProxy() })
  if (ip) headers.set(CLIENT_IP_HEADER, ip)
  else headers.delete(CLIENT_IP_HEADER)
  return getAuth().handler(new Request(req, { headers, duplex: 'half' } as RequestInit))
})

function getAuthTrustProxy() {
  return process.env.TRUST_PROXY === '1'
}
