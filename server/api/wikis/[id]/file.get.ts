import { z } from 'zod'
import { fileHash, isOwnerEditable } from '../../../utils/pages'

const query = z.object({ path: z.string().min(1).max(500) })

/** One file of the wiki, with its hash (the base for a save) and whether the owner can edit it. */
export default defineWikiHandler(async (event, ownerId) => {
  const parsed = query.safeParse(getQuery(event))
  if (!parsed.success) throw new WikiError(400, 'invalid', 'Missing file path.', 'path')
  const wiki = await wikis.open(ownerId, getRouterParam(event, 'id')!)
  // Invalid paths, hidden files and symlinks read as missing (the wiki library checks).
  const content = await wiki.read(parsed.data.path)
  if (content === null) throw new WikiError(404, 'not_found', 'File not found.')
  return { path: parsed.data.path, content, hash: fileHash(content), editable: isOwnerEditable(parsed.data.path) }
})
