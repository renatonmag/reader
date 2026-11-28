import { z } from 'zod'
import type { IngestProgress } from '~~/shared/types'
import { ingestPdf } from '../../../../utils/ingest/pdf'
import { ingestUrl } from '../../../../utils/ingest/url'
import { createTextSource } from '../../../../utils/ingest/text'

const instruction = z.string().max(500, 'Keep the instruction under 500 characters.').optional()

const body = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('url'),
    url: z.string().min(1, 'Paste a web address.').max(4000, 'That address is too long.'),
    instruction,
    allowDuplicate: z.boolean().optional(),
    /** F6: false adds the source without enqueueing an agent run. */
    run: z.boolean().optional(),
  }),
  // F4: a PDF already uploaded with `PUT …/uploads`.
  z.object({
    kind: z.literal('pdf'),
    original: z.string().regex(/^[0-9a-f]{64}\.pdf$/, 'Upload the file again.'),
    filename: z
      .string()
      .min(1)
      .max(255)
      .regex(/^[^\u0000-\u001f\u007f]+$/, 'That file name can’t be used.'),
    instruction,
    allowDuplicate: z.boolean().optional(),
    /** F6: false adds the source without enqueueing an agent run. */
    run: z.boolean().optional(),
  }),
  // F5: **New page**, an empty pasted-text source the owner then edits in place.
  z.object({ kind: z.literal('text'), instruction }),
])

type Body = Exclude<z.infer<typeof body>, { kind: 'text' }>
const ingest = (wikiId: string, input: Body, opts: NonNullable<Parameters<typeof ingestUrl>[2]>) => {
  const o = { ...opts, run: input.run }
  return input.kind === 'pdf' ? ingestPdf(wikiId, input, o) : ingestUrl(wikiId, input, o)
}

/** F6: the run the ingest enqueued with the source, if any. */
const runOf = (s: { ingest?: { status: string; runId?: string } }) =>
  s.ingest?.status === 'queued' && s.ingest.runId ? { id: s.ingest.runId, status: 'queued' as const } : null

/**
 * Adds a source (F3: URL kind; F4: PDF kind, from a staged upload; F5: an
 * empty text page, answered as JSON at once). F6: URL and PDF sources
 * enqueue an agent run in the same transaction unless `run: false`. With
 * `Accept: text/event-stream` it streams `progress` events and ends with one
 * `done` or `error` event; otherwise it answers with the source as JSON when
 * finished.
 */
export default defineWikiHandler(async (event, ownerId) => {
  const { wiki } = await wikis.open(ownerId, getRouterParam(event, 'id')!)
  const input = await readValidBody(event, body)
  if (input.kind === 'text') {
    setResponseStatus(event, 201)
    return createTextSource(wiki.id, input)
  }

  if (!(getRequestHeader(event, 'accept') ?? '').includes('text/event-stream')) {
    const abort = new AbortController()
    event.node.req.on('close', () => {
      if (!event.node.res.writableEnded) abort.abort()
    })
    const source = await ingest(wiki.id, input, { signal: abort.signal })
    setResponseStatus(event, 201)
    return { ...source, run: runOf(source) }
  }

  const stream = createEventStream(event)
  const abort = new AbortController()
  stream.onClosed(() => abort.abort())
  const send = (name: string, data: unknown) => stream.push({ event: name, data: JSON.stringify(data) }).catch(() => {})

  void (async () => {
    try {
      const source = await ingest(wiki.id, input, {
        signal: abort.signal,
        onProgress: (p: IngestProgress) => void send('progress', p),
      })
      await send('done', { source, run: runOf(source) })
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
