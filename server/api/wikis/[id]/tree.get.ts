/** F2.7: every file path in the wiki. */
export default defineWikiHandler(async (event, ownerId) => {
  const wiki = await wikis.open(ownerId, getRouterParam(event, 'id')!)
  return { paths: await wiki.tree() }
})
