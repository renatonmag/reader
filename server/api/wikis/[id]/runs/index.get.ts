/** F6: the wiki's runs, newest first, the active one first if any. */
export default defineWikiHandler(async (event, ownerId) => {
  const { wiki } = await wikis.open(ownerId, getRouterParam(event, 'id')!)
  const q = getQuery(event)
  const limit = Number(q.limit) || 20
  const before = typeof q.before === 'string' && /^[a-z0-9]{12}$/.test(q.before) ? q.before : undefined
  return runsOf(wiki.id, { limit, before })
})
