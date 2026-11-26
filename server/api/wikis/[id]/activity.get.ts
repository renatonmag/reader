import { z } from 'zod'

const query = z.object({
  before: z
    .string()
    .regex(/^[a-z0-9]{12}$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
})

/** The wiki's activity log, newest first; `?before=<id>` pages back (S.8). */
export default defineWikiHandler(async (event, ownerId) => {
  const parsed = query.safeParse(getQuery(event))
  if (!parsed.success) throw new WikiError(400, 'invalid', 'Invalid paging parameters.')
  const wiki = await wikis.open(ownerId, getRouterParam(event, 'id')!)
  return wiki.activity(parsed.data)
})
