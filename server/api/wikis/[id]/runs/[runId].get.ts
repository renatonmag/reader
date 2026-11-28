/** F6: one run, with its events. */
export default defineWikiHandler(async (event, ownerId) => {
  const { wiki } = await wikis.open(ownerId, getRouterParam(event, 'id')!)
  const run = await getApiRun(wiki.id, getRouterParam(event, 'runId')!)
  return { run, events: await eventsAfter(run.id, 0, 5000) }
})
