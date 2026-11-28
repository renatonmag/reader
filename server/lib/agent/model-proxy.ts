// The model proxy (PRD *Model proxy*): an HTTP server on a Unix socket in the
// run's `sock/` directory, the container's only way out. It forwards only
// `POST /v1/messages` (and `count_tokens`), swaps the placeholder key for the
// real credential, forces the run's model, and caps requests per run. The
// token never enters the container.
import { chmodSync, rmSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import type { Credentials } from './config'

export const ALLOWED_PATHS = new Set(['/v1/messages', '/v1/messages/count_tokens'])
export const OAUTH_BETA = 'oauth-2025-04-20'
const MAX_BODY = 32 * 1024 * 1024

/** Request headers never forwarded: the container's credentials and hop-by-hop headers. */
const DROP = new Set(['host', 'x-api-key', 'authorization', 'content-length', 'connection', 'keep-alive', 'transfer-encoding', 'proxy-authorization', 'te', 'upgrade'])

export interface ProxyOptions {
  credentials: Credentials
  model: string
  maxRequests: number
  upstream: { url: string; socketPath?: string }
  /** A refused request (other path, over the cap, bad body), for a `run.note`. */
  onRefused?: (why: string) => void
}

export interface ModelProxy {
  readonly socketPath: string
  readonly requests: number
  close(): Promise<void>
}

/** The headers to send upstream: incoming minus credentials, plus the real one. */
export function upstreamHeaders(incoming: http.IncomingHttpHeaders, cred: Credentials, bodyLength: number) {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(incoming)) {
    if (v === undefined || DROP.has(k.toLowerCase())) continue
    out[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v
  }
  if (cred.kind === 'api_key') out['x-api-key'] = cred.value
  else {
    out.authorization = `Bearer ${cred.value}`
    const betas = (out['anthropic-beta'] ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    if (!betas.includes(OAUTH_BETA)) betas.push(OAUTH_BETA)
    out['anthropic-beta'] = betas.join(',')
  }
  out['content-length'] = String(bodyLength)
  return out
}

export async function startModelProxy(sockDir: string, opts: ProxyOptions): Promise<ModelProxy> {
  const socketPath = path.join(sockDir, 'model.sock')
  rmSync(socketPath, { force: true })
  let requests = 0
  const base = new URL(opts.upstream.url)
  const agent = base.protocol === 'https:' ? https : http

  const refuse = (res: http.ServerResponse, status: number, why: string) => {
    opts.onRefused?.(why)
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ type: 'error', error: { type: 'permission_error', message: why } }))
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://proxy')
    if (req.method !== 'POST' || !ALLOWED_PATHS.has(url.pathname)) {
      req.resume()
      return refuse(res, 403, `The model proxy refused ${req.method} ${url.pathname}.`)
    }
    const counted = url.pathname === '/v1/messages'
    if (counted && requests >= opts.maxRequests) {
      req.resume()
      return refuse(res, 403, `The run hit its limit of ${opts.maxRequests} model requests.`)
    }
    if (counted) requests++

    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > MAX_BODY) req.destroy()
      else chunks.push(c)
    })
    req.on('end', () => {
      let body: Record<string, unknown>
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object')
      } catch {
        return refuse(res, 400, 'The model proxy got a request it could not read.')
      }
      body.model = opts.model
      const out = Buffer.from(JSON.stringify(body))
      const target = new URL(url.pathname + url.search, base)
      const up = agent.request(
        target,
        { method: 'POST', headers: upstreamHeaders(req.headers, opts.credentials, out.length), ...(opts.upstream.socketPath ? { socketPath: opts.upstream.socketPath } : {}) },
        (upRes) => {
          const headers = { ...upRes.headers }
          delete headers.connection
          delete headers['transfer-encoding']
          res.writeHead(upRes.statusCode ?? 502, headers)
          upRes.pipe(res)
        },
      )
      up.on('error', () => {
        if (!res.headersSent) {
          res.writeHead(502, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'The model provider was unreachable.' } }))
        } else res.destroy()
      })
      res.on('close', () => up.destroy())
      up.end(out)
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, () => resolve())
  })
  // The container's uid must be able to connect.
  chmodSync(socketPath, 0o666)

  return {
    socketPath,
    get requests() {
      return requests
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.()
        server.close(() => resolve())
        rmSync(socketPath, { force: true })
      }),
  }
}
