import { PDF_LIMITS, readUpload, stagePdf } from '../../../utils/ingest/pdf'

/**
 * Uploads a PDF (F4.2): the raw bytes, `Content-Type: application/pdf`.
 * Stores it as a staged blob and answers `{ original, bytes }`; converting it
 * is a second request (`POST …/sources { kind: 'pdf', original }`).
 * The non-simple content type also means a cross-site page can't send this
 * without a CORS preflight, which the server never allows.
 */
export default defineWikiHandler(async (event, ownerId) => {
  const { wiki } = await wikis.open(ownerId, getRouterParam(event, 'id')!)
  const type = (getRequestHeader(event, 'content-type') ?? '').split(';')[0]!.trim().toLowerCase()
  if (type !== 'application/pdf') throw new WikiError(415, 'not_a_pdf', 'This file isn’t a PDF.', 'file')
  const tooLarge = () => new WikiError(413, 'too_large', 'This PDF is over 50 MB.', 'file')
  const declared = Number(getRequestHeader(event, 'content-length'))
  if (declared > PDF_LIMITS.bytes) throw tooLarge()

  const bytes = await readUpload(event.node.req)
  const staged = await stagePdf(wiki.id, bytes)
  setResponseStatus(event, 201)
  return staged
})
