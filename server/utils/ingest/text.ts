// F5: pasted-text sources. **New page** creates `raw/text-<date>.md` and its
// manifest line at once; every save rewrites the file in place (the owner's
// text-source rule, storage S.14) with the paste rules applied, folding the
// saves of one editing session into one activity row (S.15). There's no
// draft step: the file on disk is the only copy.
// Plain imports only (no Nitro auto-imports).
import type { SourceSummary, TextSaveResult } from '../../../shared/types'
import { cleanText, UNTITLED } from '../../../shared/paste-rules'
import { WikiError, wikiAt } from '../../lib/wiki'
import { getPool } from '../db'
import { MANIFEST_PATH, serializeManifest } from '../source-manifest'
import { contentHash, newSourceId, readFrontMatter, readManifest, sourceSlug, sourceStore, textRowFields } from '../sources'
import { frontMatter, isoSeconds, sourceActivityTitle, sourceDetails } from './session'

export const TEXT_LIMITS = {
  /** Request body of a save, checked before parsing. */
  bodyBytes: 1.2 * 1024 * 1024,
  /** The body after cleanup (F3's cap). */
  markdownBytes: 1024 * 1024,
  instruction: 500,
}

/** What a new page holds: an empty title heading for the cursor to land in. */
export const EMPTY_BODY = '#\n'

const day = (d: Date) => d.toISOString().slice(0, 10)

function textFrontMatter(f: { id: string; title: string; addedAt: string; updatedAt?: string; wordCount: number }) {
  return frontMatter([
    ['source_id', f.id],
    ['kind', 'text'],
    ['title', f.title],
    ['added_at', f.addedAt],
    ['updated_at', f.updatedAt],
    ['word_count', f.wordCount],
    ['snapshot_of', null],
  ])
}

const notEditable = () => new WikiError(422, 'not_editable', 'Only pasted-text sources can be edited.')
const notFound = () => new WikiError(404, 'not_found', 'This page was deleted.')

async function textRow(wikiId: string, sourceId: string) {
  const row = await sourceStore.row(wikiId, sourceId)
  if (!row) throw notFound()
  if (row.kind !== 'text') throw notEditable()
  return row
}

/** **New page**: an empty text source, saved as one `source.added` change by the owner. */
export async function createTextSource(wikiId: string, input: { instruction?: string } = {}, now = new Date()): Promise<SourceSummary> {
  const wiki = wikiAt(wikiId)
  const lease = await wiki.lock({ kind: 'edit' })
  try {
    const manifest = await readManifest(wikiId)
    const slug = sourceSlug(`text ${day(now)}`, null, new Set(manifest.map((e) => e.path.slice(4, -3))))
    const id = newSourceId()
    const path = `raw/${slug}.md`
    const instruction = input.instruction?.trim() || null
    return await sourceStore.addSource(
      lease,
      {
        entry: { id, kind: 'text', path, title: UNTITLED, assets: [], added: day(now) },
        markdown: textFrontMatter({ id, title: UNTITLED, addedAt: isoSeconds(now), wordCount: 0 }) + EMPTY_BODY,
        title: sourceActivityTitle(UNTITLED),
        details: sourceDetails({ instruction }),
        actor: 'owner',
        row: {
          original: null,
          title: UNTITLED,
          site_name: null,
          url: null,
          canonical_url: null,
          word_count: 0,
          image_count: 0,
          instruction,
          snapshot_of: null,
          content_hash: contentHash(''),
        },
      },
      now,
    )
  } finally {
    await lease.release()
  }
}

export interface SaveTextInput {
  markdown: string
  /** Omitted: keep the current one. Empty: clear it. */
  instruction?: string
  /** The revision the client last saw. */
  revision: number
}

const conflict = (revision: number, updatedAt: Date | null) =>
  Object.assign(new WikiError(409, 'conflict', 'This page changed in another tab.'), {
    extra: { revision, updatedAt: updatedAt?.toISOString() ?? null },
  })

/**
 * Saves a text source's body (F5). Cleans it with the paste rules; writes
 * nothing when nothing changed; otherwise one `source.edited` change of the
 * file (and the manifest line, if the title changed), merged into the open
 * editing session's activity row, with the row's revision bumped.
 */
export async function saveTextSource(wikiId: string, sourceId: string, input: SaveTextInput, now = new Date()): Promise<TextSaveResult> {
  const wiki = wikiAt(wikiId)
  let row = await textRow(wikiId, sourceId)
  if (input.revision !== row.revision) throw conflict(row.revision, row.updated_at)

  const c = cleanText(input.markdown)
  if (Buffer.byteLength(c.markdown) > TEXT_LIMITS.markdownBytes) {
    throw new WikiError(413, 'too_large', 'This page is over 1 MB and isn’t being saved. Cut some text or split it into two pages.')
  }
  const hash = contentHash(c.hashInput)
  const instruction = input.instruction === undefined ? row.instruction : input.instruction.trim() || null
  const sameAs = async () => {
    if (!c.wordCount) return undefined
    const s = await sourceStore.findByContentHash(wikiId, hash, sourceId)
    return s ? { sourceId: s.id, path: s.path, title: s.title } : undefined
  }
  const result = (r: typeof row, fm: string): Promise<TextSaveResult> =>
    sameAs().then((same) => ({
      revision: r.revision,
      title: r.title,
      wordCount: r.word_count,
      savedAt: (r.updated_at ?? r.created_at).toISOString(),
      frontMatter: fm,
      ...(c.changed ? { cleaned: c.markdown } : {}),
      ...(same ? { sameAs: same } : {}),
    }))

  const lease = await wiki.lock({ kind: 'edit', id: sourceId })
  try {
    // Every save takes the lease, so the row read under it is current.
    row = await textRow(wikiId, sourceId)
    if (input.revision !== row.revision) throw conflict(row.revision, row.updated_at)
    const file = (await wiki.read(row.path)) ?? ''
    const { body } = textRowFields(file)
    const fm = file.slice(0, file.length - body.length)

    if (body === c.markdown && row.title === c.title) {
      if (instruction === row.instruction) return await result(row, fm)
      // Only the instruction changed: it lives on the row, not in the file.
      const { rows } = await getPool().query<typeof row>(
        'update app.source set instruction = $3, revision = revision + 1 where wiki_id = $1 and id = $2 returning *',
        [wikiId, sourceId, instruction],
      )
      return await result(rows[0]!, fm)
    }

    const addedAt = readFrontMatter(file).added_at ?? isoSeconds(row.created_at)
    const newFm = textFrontMatter({ id: sourceId, title: c.title, addedAt, updatedAt: isoSeconds(now), wordCount: c.wordCount })
    const put = [{ path: row.path, content: newFm + c.markdown }]
    if (c.title !== row.title) {
      const manifest = (await readManifest(wikiId)).map((e) => (e.id === sourceId ? { ...e, title: c.title } : e))
      put.push({ path: MANIFEST_PATH, content: serializeManifest(manifest) })
    }
    let saved = row
    await wiki.change(
      lease,
      {
        kind: 'source.edited',
        actor: 'owner',
        title: `Edit source: ${c.title}`,
        details: { sourceId, words: c.wordCount, saves: 1, since: now.toISOString() },
        put,
      },
      {
        now,
        mergeInto: 'editing-session',
        inTx: async (tx) => {
          const { rows } = await tx.query<typeof row>(
            `update app.source set revision = revision + 1, title = $3, word_count = $4, content_hash = $5,
               instruction = $6, updated_at = $7
             where wiki_id = $1 and id = $2 returning *`,
            [wikiId, sourceId, c.title, c.wordCount, hash, instruction, now],
          )
          saved = rows[0]!
        },
      },
    )
    return await result(saved, newFm)
  } finally {
    await lease.release()
  }
}

/**
 * Deletes a text source and its manifest line as one `source.deleted`
 * change. With `auto` (the owner left a page they never typed in) it only
 * deletes an empty, untitled page, and its activity rows go with it.
 */
export async function deleteTextSource(wikiId: string, sourceId: string, opts: { auto?: boolean } = {}) {
  const wiki = wikiAt(wikiId)
  await textRow(wikiId, sourceId)
  const lease = await wiki.lock({ kind: 'edit', id: sourceId })
  try {
    const row = await textRow(wikiId, sourceId)
    const file = (await wiki.read(row.path)) ?? ''
    const c = cleanText(textRowFields(file).body)
    if (opts.auto && (c.wordCount > 0 || c.title !== UNTITLED)) {
      throw new WikiError(409, 'not_empty', 'This page has text, so it wasn’t deleted automatically.')
    }
    const manifest = (await readManifest(wikiId)).filter((e) => e.id !== sourceId)
    await wiki.change(
      lease,
      {
        kind: 'source.deleted',
        actor: 'owner',
        title: `Delete source: ${row.title}`,
        details: { sourceId, title: row.title },
        delete: [row.path],
        put: [{ path: MANIFEST_PATH, content: serializeManifest(manifest) }],
      },
      {
        forgetSource: opts.auto ? sourceId : undefined,
        inTx: async (tx) => void (await tx.query('delete from app.source where wiki_id = $1 and id = $2', [wikiId, sourceId])),
      },
    )
  } finally {
    await lease.release()
  }
}
