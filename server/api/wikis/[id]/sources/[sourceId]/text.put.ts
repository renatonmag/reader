import { z } from 'zod'
import { saveTextSource, TEXT_LIMITS } from '../../../../../utils/ingest/text'

const body = z.object({
  markdown: z.string(),
  instruction: z.string().max(TEXT_LIMITS.instruction, 'Keep the instruction under 500 characters.').optional(),
  revision: z.number().int().positive(),
})

/**
 * Saves a pasted-text source (F5): the editor sends the whole body 400 ms
 * after the owner stops typing. `409 conflict` carries the current revision;
 * `409 busy` / `run_active` mean "try again".
 */
export default defineWikiHandler(async (event, ownerId) => {
  const { wiki } = await wikis.open(ownerId, getRouterParam(event, 'id')!)
  const length = Number(getRequestHeader(event, 'content-length') ?? 0)
  if (length > TEXT_LIMITS.bodyBytes) {
    throw new WikiError(413, 'too_large', 'This page is over 1 MB and isn’t being saved. Cut some text or split it into two pages.')
  }
  const input = await readValidBody(event, body)
  return saveTextSource(wiki.id, getRouterParam(event, 'sourceId') ?? '', input)
})
