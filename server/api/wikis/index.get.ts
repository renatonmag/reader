/** F2.3: the owner's wikis, most recently updated first. */
export default defineWikiHandler(async (_event, ownerId) => wikis.list(ownerId))
