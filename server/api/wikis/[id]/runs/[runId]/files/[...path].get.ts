/** F6.19: a page from a running run's copy (the draft preview). 404 for anything else. */
export default defineWikiHandler(async (event, ownerId) => {
  const { wiki } = await wikis.open(ownerId, getRouterParam(event, 'id')!)
  const path = decodeURIComponent(getRouterParam(event, 'path') ?? '')
  setHeader(event, 'cache-control', 'no-store')
  return draftPage(wiki.id, getRouterParam(event, 'runId')!, path)
})
