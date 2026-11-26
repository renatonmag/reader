// Sources (F3): the markdown and manifest in the wiki's directory, originals
// and images in the blob store, and an `app.source` row as an index. The files
// are the source of truth; rows can be rebuilt from the manifest and the
// files' front matter.
// Plain imports only (no Nitro auto-imports): the CLI scripts use this too.
import { randomBytes } from 'node:crypto'
import type pg from 'pg'
import type { SourceSummary } from '../../shared/types'
import { wikiAt, type ChangeOptions, type Lease } from '../lib/wiki'
import { blobStore } from './blob-store'
import { getPool } from './db'
import { MANIFEST_PATH, parseManifest, serializeManifest, type ManifestEntry } from './source-manifest'
import { SLUG_MAX } from './wiki-slug'

interface Row {
  id: string
  wiki_id: string
  kind: 'url' | 'pdf' | 'text'
  path: string
  original: string | null
  title: string
  site_name: string | null
  url: string | null
  canonical_url: string | null
  word_count: number
  image_count: number
  page_count: number | null
  instruction: string | null
  snapshot_of: string | null
  change_id: string | null
  created_at: Date
}

const toSummary = (r: Row): SourceSummary => ({
  id: r.id,
  kind: r.kind,
  path: r.path,
  original: r.original,
  title: r.title,
  url: r.url,
  canonicalUrl: r.canonical_url,
  siteName: r.site_name,
  wordCount: r.word_count,
  imageCount: r.image_count,
  pageCount: r.page_count,
  snapshotOf: r.snapshot_of,
  createdAt: r.created_at.toISOString(),
})

const db = () => getPool()

export function newSourceId() {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
  return [...randomBytes(12)].map((b) => alphabet[b % alphabet.length]).join('')
}

/** "Attention Is All You Need, explained" → "attention-is-all-you-need-explained" (may be empty). */
export function slugifySourceTitle(title: string) {
  return title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_MAX)
    .replace(/-+$/, '')
}

/** A slug for a source: from its title, else host + last path segment; unique in `taken`. */
export function sourceSlug(title: string, url: URL | null, taken: Set<string>) {
  let base = slugifySourceTitle(title)
  if (!base && url) base = slugifySourceTitle(`${url.hostname} ${url.pathname.split('/').filter(Boolean).pop() ?? ''}`)
  if (!base) base = 'source'
  if (!taken.has(base)) return base
  for (let n = 2; ; n++) {
    const suffix = `-${n}`
    const candidate = `${base.slice(0, SLUG_MAX - suffix.length).replace(/-+$/, '')}${suffix}`
    if (!taken.has(candidate)) return candidate
  }
}

export async function readManifest(wikiId: string) {
  return parseManifest(await wikiAt(wikiId).read(MANIFEST_PATH))
}

export interface NewSource {
  entry: ManifestEntry
  markdown: string
  /** The activity entry's title, e.g. `Add source: <title>`. */
  title: string
  /** The activity entry's details: url, original, instruction… */
  details: Record<string, unknown>
  row: Omit<Row, 'change_id' | 'created_at' | 'wiki_id' | 'id' | 'kind' | 'path' | 'page_count'> & { page_count?: number | null }
}

/**
 * Writes the source's markdown and its manifest line as one change, and
 * inserts the row in the same transaction as the change's activity entry.
 * Blobs must already be stored, so the manifest never names a missing one.
 */
async function addSource(lease: Lease, src: NewSource, now = new Date(), hooks: Pick<ChangeOptions, 'afterJournal' | 'afterApply'> = {}) {
  const wiki = wikiAt(lease.wikiId)
  const manifest = [...parseManifest(await wiki.read(MANIFEST_PATH)), src.entry]
  let row: Row | undefined
  await wiki.change(
    lease,
    {
      kind: 'source.added',
      actor: 'ingest',
      title: src.title,
      details: { sourceId: src.entry.id, kind: src.entry.kind, path: src.entry.path, ...src.details },
      put: [
        { path: src.entry.path, content: src.markdown },
        { path: MANIFEST_PATH, content: serializeManifest(manifest) },
      ],
    },
    { ...hooks, now, inTx: async (tx, activity) => void (row = await insertRow(tx, lease.wikiId, src, activity.id, now)) },
  )
  return toSummary(row!)
}

async function insertRow(tx: pg.PoolClient, wikiId: string, src: NewSource, changeId: string, now: Date) {
  const { rows } = await tx.query<Row>(
    `insert into app.source (id, wiki_id, kind, path, original, title, site_name, url, canonical_url,
       word_count, image_count, page_count, instruction, snapshot_of, change_id, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) returning *`,
    [
      src.entry.id,
      wikiId,
      src.entry.kind,
      src.entry.path,
      src.row.original,
      src.row.title,
      src.row.site_name,
      src.row.url,
      src.row.canonical_url,
      src.row.word_count,
      src.row.image_count,
      src.row.page_count ?? null,
      src.row.instruction,
      src.row.snapshot_of,
      changeId,
      now,
    ],
  )
  return rows[0]!
}

/** Reads `key: value` lines of YAML front matter (strings may be JSON-quoted). */
export function readFrontMatter(markdown: string): Record<string, string> {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(markdown)
  const out: Record<string, string> = {}
  if (!m) return out
  for (const l of m[1]!.split('\n')) {
    const kv = /^([\w-]+):\s*(.*?)\s*(?:#.*)?$/.exec(l)
    if (!kv) continue
    let v = kv[2]!
    if (v.startsWith('"')) {
      try {
        v = JSON.parse(v)
      } catch {
        /* keep as written */
      }
    }
    if (v !== 'null' && v !== '') out[kv[1]!] = v
  }
  return out
}

const IMAGE_BLOB = /^[0-9a-f]{64}\.(png|jpg|gif|webp|avif)$/
const PDF_BLOB = /^[0-9a-f]{64}\.pdf$/

/**
 * A blob the browser may fetch (F3.10, F4.14): an image listed as an asset, or
 * a PDF listed as a PDF source's original, in this wiki's manifest.
 * HTML originals and staged uploads never qualify. Null if not servable.
 */
export async function servableBlob(wikiId: string, file: string): Promise<{ bytes: Buffer; ext: string } | null> {
  const image = IMAGE_BLOB.exec(file)
  const pdf = PDF_BLOB.test(file)
  if (!image && !pdf) return null
  const manifest = await readManifest(wikiId)
  const listed = pdf ? manifest.some((e) => e.kind === 'pdf' && e.hash === file) : manifest.some((e) => e.assets.includes(file))
  if (!listed) return null
  const bytes = await blobStore.get(wikiId, file)
  return bytes ? { bytes, ext: pdf ? 'pdf' : image![1]! } : null
}

export const sourceStore = {
  addSource,

  async list(wikiId: string) {
    const { rows } = await db().query<Row>('select * from app.source where wiki_id = $1 order by created_at desc', [wikiId])
    return rows.map(toSummary)
  },

  async get(wikiId: string, id: string) {
    const { rows } = await db().query<Row>('select * from app.source where wiki_id = $1 and id = $2', [wikiId, id])
    return rows[0] ? toSummary(rows[0]) : null
  },

  /** The newest source with this original blob (`<sha256>.pdf`), for the upload duplicate check (F4). */
  async findByOriginal(wikiId: string, original: string) {
    const { rows } = await db().query<Row>(
      'select * from app.source where wiki_id = $1 and original = $2 order by created_at desc limit 1',
      [wikiId, original],
    )
    return rows[0] ? toSummary(rows[0]) : null
  },

  /** The newest source whose URL matches either form, for the duplicate check. */
  async findByUrl(wikiId: string, normalized: string, canonical: string) {
    const { rows } = await db().query<Row>(
      `select * from app.source where wiki_id = $1 and (canonical_url = $3 or url = $2 or canonical_url = $2)
       order by created_at desc limit 1`,
      [wikiId, normalized, canonical],
    )
    return rows[0] ? toSummary(rows[0]) : null
  },

  /**
   * Boot sweep (F3.16): deletes blobs that no manifest names and that are older
   * than `minAgeMs` (a crash between the blob puts and the change), and
   * re-creates rows for manifest entries that have none (a crash between the
   * change and its record). Rows get the `change_id` of the `source.added`
   * entry that names them. Only for live wikis: trashed ones keep their blobs
   * until purge.
   */
  async sweep(liveWikiIds: string[], minAgeMs = 24 * 60 * 60 * 1000) {
    const report = { blobsDeleted: 0, rowsRecreated: 0 }
    const live = new Set(liveWikiIds)
    for (const wikiId of await blobStore.wikis()) {
      if (!live.has(wikiId)) continue
      let manifest: ManifestEntry[]
      try {
        manifest = await readManifest(wikiId)
      } catch (e) {
        console.warn(`[sources] Could not read the manifest of ${wikiId}; leaving its blobs alone.`, e)
        continue
      }
      const referenced = new Set(manifest.flatMap((e) => [...(e.hash ? [e.hash] : []), ...e.assets]))
      for (const b of await blobStore.list(wikiId)) {
        if (referenced.has(b.name) || Date.now() - b.mtime.getTime() < minAgeMs) continue
        await blobStore.delete(wikiId, b.name)
        report.blobsDeleted++
      }
    }
    for (const wikiId of liveWikiIds) {
      let manifest: ManifestEntry[]
      try {
        manifest = await readManifest(wikiId)
      } catch {
        continue
      }
      if (!manifest.length) continue
      const { rows } = await db().query<{ id: string }>('select id from app.source where wiki_id = $1', [wikiId])
      const have = new Set(rows.map((r) => r.id))
      for (const e of manifest) {
        if (have.has(e.id)) continue
        const md = (await wikiAt(wikiId).read(e.path)) ?? ''
        const fm = readFrontMatter(md)
        await db().query(
          `insert into app.source (id, wiki_id, kind, path, original, title, site_name, url, canonical_url,
             word_count, image_count, page_count, snapshot_of, change_id, created_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
             (select id from app.wiki_activity where wiki_id = $2 and kind = 'source.added' and details->>'sourceId' = $1 limit 1),
             $14) on conflict do nothing`,
          [
            e.id,
            wikiId,
            e.kind,
            e.path,
            e.hash ?? null,
            e.title,
            fm.site_name ?? fm.author ?? null,
            fm.url ?? e.url ?? null,
            fm.canonical_url ?? null,
            Number(fm.word_count) || 0,
            e.assets.length,
            Number(fm.pages) || null,
            e.snapshot_of && have.has(e.snapshot_of) ? e.snapshot_of : null,
            fm.fetched_at || fm.added_at ? new Date((fm.fetched_at || fm.added_at)!) : new Date(`${e.added}T00:00:00Z`),
          ],
        )
        have.add(e.id)
        report.rowsRecreated++
      }
    }
    // Rows re-created before their change was recorded (replayed at boot).
    await db().query(
      `update app.source s set change_id = a.id from app.wiki_activity a
       where s.change_id is null and s.wiki_id = any($1) and a.wiki_id = s.wiki_id
         and a.kind = 'source.added' and a.details->>'sourceId' = s.id`,
      [liveWikiIds],
    )
    return report
  },
}
