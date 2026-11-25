import { z } from 'zod'

const query = z.object({ path: z.string().min(1).max(500) })

/** One file on `main`, for the workspace's read-only view (F8 replaces it). */
export default defineWikiHandler(async (event, ownerId) => {
  const parsed = query.safeParse(getQuery(event))
  if (!parsed.success) throw new WikiError(400, 'invalid', 'Missing file path.', 'path')
  const wiki = await wikiStore.get(ownerId, getRouterParam(event, 'id')!)
  // Only paths that are in the tree are read (checked inside readFile).
  const content = await wikiRepo.readFile(wiki.id, parsed.data.path)
  if (content === null) throw new WikiError(404, 'not_found', 'File not found.')
  return { path: parsed.data.path, content }
})
