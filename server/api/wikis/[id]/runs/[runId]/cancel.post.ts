/** F6: Stop. A queued run is dropped at once; a running one is killed by its worker. A no-op on final runs. */
export default defineWikiHandler(async (event, ownerId) => {
  const { wiki } = await wikis.open(ownerId, getRouterParam(event, 'id')!)
  const result = await cancelRun(wiki.id, getRouterParam(event, 'runId')!)
  setResponseStatus(event, 202)
  return { result }
})
