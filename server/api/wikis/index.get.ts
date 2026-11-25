/** F2.3: the owner's wikis, most recently updated first. */
export default defineWikiHandler(async (_event, ownerId) =>
  Promise.all((await wikiStore.list(ownerId)).map(withPageCount)),
)
