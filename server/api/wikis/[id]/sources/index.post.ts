import { z } from 'zod'
import type { IngestProgress } from '~~/shared/types'
import { ingestUrl } from '../../../../utils/ingest/url'

const body = z.object({
  kind: z.literal('url'),
  url: z.string().min(1, 'Paste a web address.').max(4000, 'That address is too long.'),
  instruction: z.string().max(500, 'Keep the instruction under 500 characters.').optional(),
  allowDuplicate: z.boolean().optional(),
})

/**
 * Adds a source (F3: URL kind). With `Accept: text/event-stream` it streams
 * `progress` events and ends with one `done` or `error` event; otherwise it
 * answers with the source as JSON when finished.
 */
export default defineWikiHandler(async (event, ownerId) => {
  const wiki = await wikiStore.get(ownerId, getRouterParam(event, 'id')!)
  const input = await readValidBody(event, body)

  if (!(getRequestHeader(event, 'accept') ?? '').includes('text/event-stream')) {
    const abort = new AbortController()
    event.node.req.on('close', () => {
      if (!event.node.res.writableEnded) abort.abort()
    })
    const source = await ingestUrl(wiki.id, input, { signal: abort.signal })
    setResponseStatus(event, 201)
    return source
  }

  const stream = createEventStream(event)
  const abort = new AbortController()
  stream.onClosed(() => abort.abort())
  const send = (name: string, data: unknown) => stream.push({ event: name, data: JSON.stringify(data) }).catch(() => {})

  void (async () => {
    try {
      const source = await ingestUrl(wiki.id, input, {
        signal: abort.signal,
        onProgress: (p: IngestProgress) => void send('progress', p),
      })
      await send('done', { source })
    } catch (e) {
      if (e instanceof WikiError) {
        await send('error', { ...e.extra, status: e.status, error: e.code, message: e.message, field: e.field })
      } else {
        console.error('[sources] Ingest failed:', e)
        await send('error', { status: 500, error: 'internal', message: 'Something went wrong while adding this source.' })
      }
    } finally {
      await stream.close().catch(() => {})
    }
  })()

  return stream.send()
})
