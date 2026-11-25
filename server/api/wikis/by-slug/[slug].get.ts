/** F2.7 / F2.12: a wiki by its slug, or by a slug it had before a rename. */
export default defineWikiHandler(async (event, ownerId) => {
  const { wiki, redirected } = await wikiStore.bySlug(ownerId, getRouterParam(event, 'slug')!)
  return { wiki: await withPageCount(wiki), redirected }
})
