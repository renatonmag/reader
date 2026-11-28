// One LISTEN connection per process for the run channels: `agent_run` (a run
// was enqueued), `agent_run_event` (a run has new events), `agent_run_cancel`
// (Stop was pressed). Everyone who waits on these also polls, so a dropped
// connection only makes things slower, never stuck.
import { EventEmitter } from 'node:events'
import pg from 'pg'

const CHANNELS = ['agent_run', 'agent_run_event', 'agent_run_cancel'] as const
export type Channel = (typeof CHANNELS)[number]

const bus = new EventEmitter()
bus.setMaxListeners(0)
let client: pg.Client | null = null
let connecting: Promise<void> | null = null
let closed = false

async function connect() {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL })
  c.on('notification', (n) => bus.emit(n.channel, n.payload ?? ''))
  c.on('error', () => {
    if (client === c) client = null
    c.end().catch(() => {})
    if (!closed) setTimeout(() => void ensure(), 2000).unref()
  })
  await c.connect()
  for (const ch of CHANNELS) await c.query(`listen ${ch}`)
  client = c
}

function ensure() {
  if (client || closed) return Promise.resolve()
  connecting ??= connect()
    .catch(() => {
      if (!closed) setTimeout(() => void ensure(), 2000).unref()
    })
    .finally(() => {
      connecting = null
    })
  return connecting
}

/** Calls `fn(payload)` on each notification on `channel`. Returns the unsubscribe function. */
export function subscribe(channel: Channel, fn: (payload: string) => void) {
  closed = false
  void ensure()
  bus.on(channel, fn)
  return () => void bus.off(channel, fn)
}

export async function closeListener() {
  closed = true
  const c = client
  client = null
  await c?.end().catch(() => {})
}
