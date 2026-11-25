import { z } from 'zod'

const body = z.object({ confirmName: z.string() })

/** F2.6: soft delete with the exact name typed; the repo moves to the trash. */
export default defineWikiHandler(async (event, ownerId) => {
  const { confirmName } = await readValidBody(event, body)
  const wiki = await wikiStore.remove(ownerId, getRouterParam(event, 'id')!, confirmName)
  return { ...wiki, trashDays: TRASH_DAYS }
})
