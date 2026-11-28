// F6 acceptance criterion 11: the model proxy against a local fake upstream on
// a Unix socket.
import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { OAUTH_BETA, startModelProxy, type ModelProxy } from '../../server/lib/agent/model-proxy'

const tmp = mkdtempSync(path.join(os.tmpdir(), 'f6-proxy-'))
const upstreamSock = path.join(tmp, 'upstream.sock')
const seen: { method: string; url: string; headers: http.IncomingHttpHeaders; body: Record<string, unknown> }[] = []
let upstream: http.Server
let proxy: ModelProxy
const refused: string[] = []

function call(sock: string, method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
    const req = http.request({ socketPath: sock, method, path: url, headers: { 'content-type': 'application/json', ...headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }))
    })
    req.on('error', reject)
    req.end(data)
  })
}

beforeAll(async () => {
  upstream = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      seen.push({ method: req.method!, url: req.url!, headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString() || '{}') })
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('event: message_start\ndata: {}\n\n')
      res.end('event: message_stop\ndata: {}\n\n')
    })
  })
  await new Promise<void>((r) => upstream.listen(upstreamSock, r))
  proxy = await startModelProxy(tmp, {
    credentials: { kind: 'subscription', value: 'sk-ant-oat-REAL-TOKEN' },
    model: 'claude-sonnet-5-5',
    maxRequests: 3,
    upstream: { url: 'http://upstream.local', socketPath: upstreamSock },
    onRefused: (why) => refused.push(why),
  })
})

afterAll(async () => {
  await proxy.close()
  await new Promise((r) => upstream.close(r))
  rmSync(tmp, { recursive: true, force: true })
})

describe('model proxy', () => {
  it('forwards /v1/messages with the real credential, the forced model, and streams back', async () => {
    const res = await call(proxy.socketPath, 'POST', '/v1/messages?beta=true', { model: 'claude-opus-5-5', messages: [] }, {
      'x-api-key': 'sandbox-placeholder',
      authorization: 'Bearer nope',
      'anthropic-beta': 'prompt-caching-2024-07-31',
    })
    expect(res.status).toBe(200)
    expect(res.body).toContain('message_stop')
    const got = seen.at(-1)!
    expect(got.url).toBe('/v1/messages?beta=true')
    expect(got.body.model).toBe('claude-sonnet-5-5')
    expect(got.headers.authorization).toBe('Bearer sk-ant-oat-REAL-TOKEN')
    expect(got.headers['x-api-key']).toBeUndefined()
    expect(String(got.headers['anthropic-beta']).split(',')).toEqual(['prompt-caching-2024-07-31', OAUTH_BETA])
  })

  it('allows count_tokens without counting it', async () => {
    const res = await call(proxy.socketPath, 'POST', '/v1/messages/count_tokens', { model: 'x', messages: [] })
    expect(res.status).toBe(200)
  })

  it('refuses every other path and method', async () => {
    const before = seen.length
    expect((await call(proxy.socketPath, 'GET', '/v1/models')).status).toBe(403)
    expect((await call(proxy.socketPath, 'POST', '/api/oauth/profile', {})).status).toBe(403)
    expect((await call(proxy.socketPath, 'POST', '/v1/messages/../../evil', {})).status).toBe(403)
    expect(seen.length).toBe(before)
    expect(refused.some((r) => r.includes('/v1/models'))).toBe(true)
  })

  it('refuses requests over the cap', async () => {
    expect((await call(proxy.socketPath, 'POST', '/v1/messages', { messages: [] })).status).toBe(200)
    expect((await call(proxy.socketPath, 'POST', '/v1/messages', { messages: [] })).status).toBe(200)
    expect(proxy.requests).toBe(3)
    const over = await call(proxy.socketPath, 'POST', '/v1/messages', { messages: [] })
    expect(over.status).toBe(403)
    expect(over.body).toContain('limit of 3 model requests')
  })

  it('sends an API key as x-api-key', async () => {
    const dir = mkdtempSync(path.join(tmp, 'key-'))
    const p = await startModelProxy(dir, {
      credentials: { kind: 'api_key', value: 'sk-ant-api-REAL' },
      model: 'm',
      maxRequests: 5,
      upstream: { url: 'http://upstream.local', socketPath: upstreamSock },
    })
    try {
      expect((await call(p.socketPath, 'POST', '/v1/messages', { messages: [] }, { 'x-api-key': 'sandbox-placeholder' })).status).toBe(200)
      const got = seen.at(-1)!
      expect(got.headers['x-api-key']).toBe('sk-ant-api-REAL')
      expect(got.headers.authorization).toBeUndefined()
      expect(got.headers['anthropic-beta']).toBeUndefined()
    } finally {
      await p.close()
    }
  })
})
