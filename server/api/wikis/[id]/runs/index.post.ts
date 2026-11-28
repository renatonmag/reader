import { z } from 'zod'

const body = z.object({
  operation: z.literal('ingest'),
  sourceId: z.string().regex(/^[a-z0-9]{12}$/, 'Pick a source.'),
  instruction: z.string().max(500, 'Keep the instruction under 500 characters.').optional(),
  retryOf: z.string().regex(/^[a-z0-9]{12}$/).optional(),
})

/** F6: enqueue an ingest run for a source (Send to agent, Retry). */
export default defineWikiHandler(async (event, ownerId) => {
  const { wiki } = await wikis.open(ownerId, getRouterParam(event, 'id')!)
  const input = await readValidBody(event, body)
  const run = await enqueueIngest(wiki.id, input)
  setResponseStatus(event, 201)
  return run
})
