import { IMAGE_TYPES, type ImageExt } from '../../../../utils/ingest/images'
import { servableBlob } from '../../../../utils/sources'

/**
 * One image of this wiki's sources (F3.10), or a PDF source's original
 * (F4.14). Served only if the wiki's manifest on `main` lists it (images as
 * assets, PDFs as a source's `hash`); the blob key is built from the
 * authorized wiki's id. HTML originals and staged uploads are never served.
 */
export default defineWikiHandler(async (event, ownerId) => {
  const wiki = await wikiStore.get(ownerId, getRouterParam(event, 'id')!)
  const file = getRouterParam(event, 'file') ?? ''
  const blob = await servableBlob(wiki.id, file)
  if (!blob) throw new WikiError(404, 'not_found', 'File not found.')
  const common = {
    'content-length': blob.bytes.length,
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; sandbox",
    'cache-control': 'private, max-age=31536000, immutable',
  }
  if (blob.ext === 'pdf') {
    // Fetched by the app and rendered with pdf.js. Opened directly, it
    // downloads instead of rendering with the browser's plugin on our origin.
    setResponseHeaders(event, { ...common, 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${file}"` })
  } else {
    setResponseHeaders(event, { ...common, 'content-type': IMAGE_TYPES[blob.ext as ImageExt], 'content-disposition': 'inline' })
  }
  return blob.bytes
})
