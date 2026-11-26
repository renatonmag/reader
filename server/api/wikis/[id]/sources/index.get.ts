/**
 * The wiki's sources, newest first (F3.13). `?original=<sha256>.pdf` narrows
 * it to the source with that original, for the client's duplicate check
 * before uploading a PDF (F4.10).
 */
export default defineWikiHandler(async (event, ownerId) => {
  const { wiki } = await wikis.open(ownerId, getRouterParam(event, 'id')!)
  const original = getQuery(event).original
  if (typeof original === 'string') {
    if (!/^[0-9a-f]{64}\.pdf$/.test(original)) return []
    const found = await sourceStore.findByOriginal(wiki.id, original)
    return found ? [found] : []
  }
  return sourceStore.list(wiki.id)
})
