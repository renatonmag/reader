// The owner's edits to the wiki's own files: pages under `wiki/`, `index.md`
// and `SCHEMA.md`. The editor sends the body; the front matter on disk is
// kept as it is. Saves of one page in a row fold into one `page.edited`
// activity row (like F5's text sources). Sources under `raw/` aren't edited
// here: pasted text has its own save (`ingest/text.ts`), the rest are immutable.
// Plain imports only (no Nitro auto-imports).
import { createHash } from 'node:crypto'
import { WikiError, wikiAt } from '../lib/wiki'

export const PAGE_LIMITS = { bodyBytes: 1.2 * 1024 * 1024, markdownBytes: 1024 * 1024 }

const FRONT_MATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/

/**
 * The editor's serializer escapes `[` in text, which would turn the agent's
 * `[[wikilinks]]` into `\[\[wikilinks]]` on any page the owner edits.
 */
export const unescapeWikilinks = (md: string) => md.replace(/\\\[\\\[([^\]\n]+?)\\?\]\\?\]/g, '[[$1]]')

/** Identifies a version of a file, so a save can tell the file moved on under it. */
export const fileHash = (s: string) => createHash('sha256').update(s).digest('hex')

/** Whether the owner can edit `path` in the editor. */
export function isOwnerEditable(path: string) {
  return path === 'index.md' || path === 'SCHEMA.md' || /^wiki\/(?:[a-z0-9]+(?:-[a-z0-9]+)*\/)*[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(path)
}

export interface SavePageResult {
  hash: string
  savedAt: string
}

const conflict = (hash: string | null) =>
  Object.assign(new WikiError(409, 'conflict', 'This page changed since you opened it.'), { extra: { hash } })

/** Saves the body of an owner-editable file; `base` is the hash of the version the editor started from. */
export async function savePage(wikiId: string, input: { path: string; markdown: string; base: string }, now = new Date()): Promise<SavePageResult> {
  if (!isOwnerEditable(input.path)) throw new WikiError(422, 'not_editable', 'This file can’t be edited.')
  if (Buffer.byteLength(input.markdown) > PAGE_LIMITS.markdownBytes) {
    throw new WikiError(413, 'too_large', 'This page is over 1 MB and isn’t being saved. Cut some text or split it into two pages.')
  }
  const wiki = wikiAt(wikiId)
  const lease = await wiki.lock({ kind: 'edit' })
  try {
    const current = await wiki.read(input.path)
    if (current === null) throw new WikiError(404, 'not_found', 'This page was deleted.')
    const hash = fileHash(current)
    if (hash !== input.base) throw conflict(hash)
    const fm = FRONT_MATTER.exec(current)?.[0] ?? ''
    const content = fm + unescapeWikilinks(input.markdown)
    if (content === current) return { hash, savedAt: now.toISOString() }
    await wiki.change(
      lease,
      {
        kind: 'page.edited',
        actor: 'owner',
        title: `Edit page: ${input.path}`,
        details: { path: input.path, saves: 1, since: now.toISOString() },
        put: [{ path: input.path, content }],
      },
      { now, mergeInto: 'editing-session' },
    )
    return { hash: fileHash(content), savedAt: now.toISOString() }
  } finally {
    await lease.release()
  }
}
