import { z } from 'zod'

const body = z.object({ name: wikiNameSchema })

/** F2.5: renames a wiki; the slug follows, the repo is untouched. */
export default defineWikiHandler(async (event, ownerId) => {
  const { name } = await readValidBody(event, body)
  return withPageCount(await wikiStore.rename(ownerId, getRouterParam(event, 'id')!, name))
})
