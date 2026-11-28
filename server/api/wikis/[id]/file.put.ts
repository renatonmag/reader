import { z } from 'zod'
import { PAGE_LIMITS, savePage } from '../../../utils/pages'

const body = z.object({
  path: z.string().min(1).max(500),
  markdown: z.string(),
  base: z.string().regex(/^[0-9a-f]{64}$/),
})

/**
 * Saves the body of a wiki page, `index.md` or `SCHEMA.md` as the owner
 * types. `409 conflict` carries the file's current hash; `409 busy` /
 * `run_active` mean "try again".
 */
export default defineWikiHandler(async (event, ownerId) => {
  const { wiki } = await wikis.open(ownerId, getRouterParam(event, 'id')!)
  const length = Number(getRequestHeader(event, 'content-length') ?? 0)
  if (length > PAGE_LIMITS.bodyBytes) {
    throw new WikiError(413, 'too_large', 'This page is over 1 MB and isn’t being saved. Cut some text or split it into two pages.')
  }
  return savePage(wiki.id, await readValidBody(event, body))
})
