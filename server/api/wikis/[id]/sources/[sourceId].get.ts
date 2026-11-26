/** One source's row (F3.13). */
export default defineWikiHandler(async (event, ownerId) => {
  const { wiki } = await wikis.open(ownerId, getRouterParam(event, 'id')!)
  const source = await sourceStore.get(wiki.id, getRouterParam(event, 'sourceId') ?? '')
  if (!source) throw new WikiError(404, 'not_found', 'Source not found.')
  return source
})
