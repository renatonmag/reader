import type { AgentRunEvent } from '~~/shared/types'

/**
 * F6: the run's events over SSE. Sends stored events after `Last-Event-ID`
 * (or `?after=`), then tails new ones (NOTIFY plus a 2 s poll), and ends
 * after `run.ended`.
 */
export default defineWikiHandler(async (event, ownerId) => {
  const { wiki } = await wikis.open(ownerId, getRouterParam(event, 'id')!)
  const run = await runForWiki(wiki.id, getRouterParam(event, 'runId')!)
  const header = Number(getRequestHeader(event, 'last-event-id'))
  const query = Number(getQuery(event).after)
  let last = Number.isFinite(header) && header > 0 ? header : Number.isFinite(query) && query > 0 ? query : 0

  const stream = createEventStream(event)
  let closed = false
  let pumping: Promise<void> | null = null
  let again = false

  const send = (e: AgentRunEvent) => stream.push({ id: String(e.seq), event: e.type, data: JSON.stringify(e.data) })
  const finish = async () => {
    if (closed) return
    closed = true
    clearInterval(poll)
    unsubscribe()
    await stream.close().catch(() => {})
  }
  const pump = () => {
    if (pumping) {
      again = true
      return pumping
    }
    pumping = (async () => {
      do {
        again = false
        const events = await eventsAfter(run.id, last)
        for (const e of events) {
          if (closed) return
          await send(e)
          last = e.seq
          if (e.type === 'run.ended') return void (await finish())
        }
      } while (again && !closed)
    })()
      .catch(() => finish())
      .finally(() => {
        pumping = null
      })
    return pumping
  }

  const unsubscribe = subscribeAgent('agent_run_event', (id) => id === run.id && void pump())
  const poll = setInterval(() => void pump(), 2000)
  stream.onClosed(() => void finish())
  void pump()
  return stream.send()
})
