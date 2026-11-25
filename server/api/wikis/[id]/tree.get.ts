/** F2.7: every file path on `main`. */
export default defineWikiHandler(async (event, ownerId) => {
  const wiki = await wikiStore.get(ownerId, getRouterParam(event, 'id')!)
  return { paths: await wikiRepo.listTree(wiki.id) }
})
