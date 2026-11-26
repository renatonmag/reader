/** The wiki's sources, newest first (F3.13). */
export default defineWikiHandler(async (event, ownerId) => {
  const wiki = await wikiStore.get(ownerId, getRouterParam(event, 'id')!)
  return sourceStore.list(wiki.id)
})
