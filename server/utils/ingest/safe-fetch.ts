// The only way the server fetches a URL on the owner's behalf (F3). Guards
// against SSRF: only public addresses on ports 80/443, the connection is made
// to the address that was checked (no DNS rebinding), every redirect is checked
// again, and bodies are capped by size and time.
import dns from 'node:dns'
import net from 'node:net'
import { Agent, fetch as undiciFetch } from 'undici'
import { WikiError } from '../../lib/wiki'

const blocked = new net.BlockList()
for (const [a, p] of [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // CGNAT
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local, cloud metadata
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, broadcast
] as const) blocked.addSubnet(a, p, 'ipv4')
for (const [a, p] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96], // NAT64 can reach IPv4 private ranges
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001:db8::', 32],
  ['2002::', 16], // 6to4 embeds an IPv4 address
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['fec0::', 10],
  ['ff00::', 8], // multicast
] as const) blocked.addSubnet(a, p, 'ipv6')

/** An IPv4-mapped IPv6 address (`::ffff:7f00:1`, `::ffff:127.0.0.1`) as plain IPv4. */
function unmapIPv4(address: string) {
  const m = /^::ffff:(?:0:)?(.+)$/i.exec(address)
  if (!m) return null
  const rest = m[1]!
  if (net.isIPv4(rest)) return rest
  const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(rest)
  if (!hex) return null
  const hi = parseInt(hex[1]!, 16)
  const lo = parseInt(hex[2]!, 16)
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`
}

/** True for addresses on the public internet; false for anything private, local or reserved. */
export function isPublicAddress(address: string) {
  const bare = address.replace(/^\[|\]$/g, '').replace(/%.*$/, '')
  if (net.isIPv4(bare)) return !blocked.check(bare, 'ipv4')
  if (net.isIPv6(bare)) {
    const v4 = unmapIPv4(bare)
    if (v4) return !blocked.check(v4, 'ipv4')
    // IPv4-compatible (deprecated) ::a.b.c.d
    const compat = /^::(\d+\.\d+\.\d+\.\d+)$/.exec(bare)
    if (compat) return false
    return !blocked.check(bare, 'ipv6')
  }
  return false
}

/** `host:port` pairs tests may fetch from. Only honoured when NODE_ENV=test. */
function allowedHosts() {
  if (process.env.NODE_ENV !== 'test') return new Set<string>()
  return new Set((process.env.INGEST_ALLOW_HOSTS ?? '').split(',').map((s) => s.trim()).filter(Boolean))
}

/** Boot check: the test-only allow list must never be set in production. */
export function assertIngestEnvSafe() {
  if (process.env.INGEST_ALLOW_HOSTS?.trim() && process.env.NODE_ENV === 'production') {
    throw new Error('[ingest] INGEST_ALLOW_HOSTS is for tests only and must not be set in production.')
  }
}

const blockedError = () => new WikiError(400, 'blocked_address', 'This address points to a private network and can’t be fetched.', 'url')

/** Throws unless `url` is http(s) on port 80/443 (or allow-listed), without credentials. */
export function checkUrl(url: URL) {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new WikiError(400, 'invalid_url', 'That doesn’t look like a web address.', 'url')
  }
  if (url.username || url.password) throw new WikiError(400, 'invalid_url', 'Web addresses with a user name or password aren’t supported.', 'url')
  if (allowedHosts().has(url.host)) return
  if (url.port && url.port !== '80' && url.port !== '443') throw blockedError()
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (net.isIP(host) && !isPublicAddress(host)) throw blockedError()
  if (!net.isIP(host) && (host === 'localhost' || host.endsWith('.localhost') || !host.includes('.'))) throw blockedError()
}

/**
 * dns.lookup that only ever returns public addresses. The agent connects with
 * what this returns, so the address checked is the address used.
 */
function guardedLookup(hostname: string, options: dns.LookupOptions, callback: (...args: any[]) => void) {
  dns.lookup(hostname, { all: true, family: options.family, hints: options.hints }, (err, addresses) => {
    if (err) return callback(err)
    const list = addresses as dns.LookupAddress[]
    if (!list.length || list.some((a) => !isPublicAddress(a.address))) {
      const e = Object.assign(new Error(`Blocked address for ${hostname}`), { code: 'EBLOCKED' })
      return callback(e)
    }
    if (options.all) callback(null, list)
    else callback(null, list[0]!.address, list[0]!.family)
  })
}

let guardedAgent: Agent | undefined
let testAgent: Agent | undefined
const agentFor = (url: URL) => {
  if (allowedHosts().has(url.host)) return (testAgent ??= new Agent({ headersTimeout: 15_000, bodyTimeout: 15_000, connectTimeout: 10_000 }))
  return (guardedAgent ??= new Agent({
    connect: { lookup: guardedLookup, timeout: 10_000 },
    headersTimeout: 15_000,
    bodyTimeout: 15_000,
  }))
}

export const USER_AGENT = 'LLMWiki/0.1 (+personal research tool)'

export interface FetchResult {
  /** The final URL, after redirects. */
  url: URL
  status: number
  contentType: string
  bytes: Buffer
}

export interface SafeFetchOptions {
  accept: string
  maxBytes: number
  signal: AbortSignal
  maxRedirects?: number
  /** Called with the response headers before the body is read; throw to stop. */
  onHeaders?: (contentType: string, contentLength: number | null) => void
}

const isBlockedCause = (e: unknown): boolean => {
  for (let c = e as { code?: string; cause?: unknown } | undefined; c; c = c.cause as typeof c) {
    if (c.code === 'EBLOCKED') return true
  }
  return false
}

/** GET with every SSRF guard. Throws `WikiError`s with the PRD's error codes. */
export async function safeFetch(input: URL, opts: SafeFetchOptions): Promise<FetchResult> {
  let url = input
  for (let hop = 0; ; hop++) {
    checkUrl(url)
    let res: Awaited<ReturnType<typeof undiciFetch>>
    try {
      res = await undiciFetch(url, {
        method: 'GET',
        redirect: 'manual',
        signal: opts.signal,
        dispatcher: agentFor(url),
        headers: { accept: opts.accept, 'user-agent': USER_AGENT, 'accept-language': 'en;q=1, *;q=0.5' },
      })
    } catch (e) {
      if (opts.signal.aborted) throw opts.signal.reason instanceof WikiError ? opts.signal.reason : timeoutError()
      if (isBlockedCause(e)) throw blockedError()
      const code = (e as { cause?: { code?: string } }).cause?.code
      if (code === 'UND_ERR_HEADERS_TIMEOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') throw timeoutError()
      throw new WikiError(502, 'fetch_failed', `Couldn’t reach ${url.hostname}.`, 'url')
    }

    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      await res.body?.cancel().catch(() => {})
      if (hop >= (opts.maxRedirects ?? 5)) throw new WikiError(502, 'fetch_failed', 'The site redirected too many times.', 'url')
      try {
        url = new URL(res.headers.get('location')!, url)
      } catch {
        throw new WikiError(502, 'fetch_failed', 'The site sent a broken redirect.', 'url')
      }
      continue
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      throw new WikiError(502, 'fetch_failed', `The site answered with ${res.status}${res.statusText ? ` ${res.statusText}` : ''}.`, 'url')
    }

    const contentType = (res.headers.get('content-type') ?? '').toLowerCase()
    const length = Number(res.headers.get('content-length'))
    opts.onHeaders?.(contentType, Number.isFinite(length) && length > 0 ? length : null)
    if (Number.isFinite(length) && length > opts.maxBytes) {
      await res.body?.cancel().catch(() => {})
      throw tooLarge(opts.maxBytes)
    }

    // Count decoded bytes as they arrive; stop at the cap.
    const chunks: Buffer[] = []
    let size = 0
    try {
      for await (const chunk of res.body ?? []) {
        size += chunk.length
        if (size > opts.maxBytes) {
          await res.body?.cancel().catch(() => {})
          throw tooLarge(opts.maxBytes)
        }
        chunks.push(Buffer.from(chunk))
      }
    } catch (e) {
      if (e instanceof WikiError) throw e
      if (opts.signal.aborted) throw opts.signal.reason instanceof WikiError ? opts.signal.reason : timeoutError()
      const code = (e as { code?: string; cause?: { code?: string } }).code ?? (e as { cause?: { code?: string } }).cause?.code
      if (code === 'UND_ERR_BODY_TIMEOUT') throw timeoutError()
      throw new WikiError(502, 'fetch_failed', `The connection to ${url.hostname} broke off.`, 'url')
    }
    return { url, status: res.status, contentType, bytes: Buffer.concat(chunks) }
  }
}

export const timeoutError = () => new WikiError(504, 'timeout', 'The site took too long to respond.', 'url')

const tooLarge = (max: number) =>
  new WikiError(413, 'too_large', `This page is too large to add (over ${Math.round(max / 1024 / 1024)} MB).`, 'url')
