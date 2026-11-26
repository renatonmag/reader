import { IMAGE_TYPES, type ImageExt } from '../../../../utils/ingest/images'

const IMAGE_NAME = /^[0-9a-f]{64}\.(png|jpg|gif|webp|avif)$/

/**
 * One image of this wiki's sources (F3.10). Served only if the wiki's manifest
 * on `main` lists it; the blob key is built from the authorized wiki's id.
 * Originals (.html) are never served to the browser.
 */
export default defineWikiHandler(async (event, ownerId) => {
  const wiki = await wikiStore.get(ownerId, getRouterParam(event, 'id')!)
  const file = getRouterParam(event, 'file') ?? ''
  const m = IMAGE_NAME.exec(file)
  if (!m) throw new WikiError(404, 'not_found', 'File not found.')
  const listed = (await readManifest(wiki.id)).some((e) => e.assets.includes(file))
  const bytes = listed ? await blobStore.get(wiki.id, file) : null
  if (!bytes) throw new WikiError(404, 'not_found', 'File not found.')
  setResponseHeaders(event, {
    'content-type': IMAGE_TYPES[m[1] as ImageExt],
    'content-length': bytes.length,
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; sandbox",
    'content-disposition': 'inline',
    'cache-control': 'private, max-age=31536000, immutable',
  })
  return bytes
})
