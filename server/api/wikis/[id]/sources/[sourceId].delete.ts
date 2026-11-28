import { deleteTextSource } from '../../../../utils/ingest/text'

/**
 * Deletes a pasted-text source and its manifest line (F5). `?auto=1` is the
 * editor removing a page the owner left empty: it refuses (`409 not_empty`)
 * if the page has text, and leaves no activity trace. URL and PDF sources
 * can't be deleted (`422 not_editable`).
 */
export default defineWikiHandler(async (event, ownerId) => {
  const { wiki } = await wikis.open(ownerId, getRouterParam(event, 'id')!)
  await deleteTextSource(wiki.id, getRouterParam(event, 'sourceId') ?? '', { auto: getQuery(event).auto === '1' })
  setResponseStatus(event, 204)
  return null
})
