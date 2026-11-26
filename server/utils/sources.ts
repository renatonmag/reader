// Sources (F3): the markdown and manifest in git, originals and images in the
// blob store, and an `app.source` row as an index. Git is the source of truth;
// rows can be rebuilt from the manifest and the files' front matter.
// Plain imports only (no Nitro auto-imports): the CLI scripts use this too.
import { randomBytes } from 'node:crypto'
import type { SourceSummary } from '../../shared/types'
import { blobStore } from './blob-store'
import { getPool } from './db'
import { assertAppendOnly, MANIFEST_PATH, parseManifest, serializeManifest, type ManifestEntry } from './source-manifest'
import { wikiRepo } from './wiki-repo'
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
  commit_sha: string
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

export async function readManifest(wikiId: string, ref = 'refs/heads/main') {
  return parseManifest(await wikiRepo.readAt(wikiId, ref, MANIFEST_PATH))
}

export interface NewSource {
  entry: ManifestEntry
  markdown: string
  message: string
  row: Omit<Row, 'commit_sha' | 'created_at' | 'wiki_id' | 'id' | 'kind' | 'path' | 'page_count'> & { page_count?: number | null }
}

/**
 * Commits the source's markdown and its manifest line on `main`, then inserts
 * the row. Blobs must already be stored, so the manifest never names a missing one.
 */
async function commitAndRecord(wikiId: string, src: NewSource, now = new Date(), afterCommit?: () => Promise<void> | void) {
  const current = await wikiRepo.readAt(wikiId, 'refs/heads/main', MANIFEST_PATH)
  const manifest = [...parseManifest(current), src.entry]
  const commit = await wikiRepo.commitFiles(
    wikiId,
    [
      { path: src.entry.path, content: src.markdown },
      { path: MANIFEST_PATH, content: serializeManifest(manifest) },
    ],
    src.message,
    {
      date: now,
      validate: (p, before, after) => {
        if (p !== MANIFEST_PATH) throw new Error(`Refusing to replace ${p}`)
        assertAppendOnly(before, after)
      },
    },
  )
  await afterCommit?.()
  const { rows } = await db().query<Row>(
    `insert into app.source (id, wiki_id, kind, path, original, title, site_name, url, canonical_url,
       word_count, image_count, page_count, instruction, snapshot_of, commit_sha, created_at)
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
      commit,
      now,
    ],
  )
  await db().query('update app.wiki set updated_at = $2 where id = $1', [wikiId, now])
  return toSummary(rows[0]!)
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
 * a PDF listed as a PDF source's original, in this wiki's manifest on `main`.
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
  commitAndRecord,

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
   * than `minAgeMs` (a crash between the blob puts and the commit), and
   * re-creates rows for manifest entries that have none (a crash between the
   * commit and the insert). Only for live wikis: trashed ones keep their blobs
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
        const md = (await wikiRepo.readAt(wikiId, 'refs/heads/main', e.path)) ?? ''
        const fm = readFrontMatter(md)
        const commit = await wikiRepo.lastCommitFor(wikiId, e.path)
        await db().query(
          `insert into app.source (id, wiki_id, kind, path, original, title, site_name, url, canonical_url,
             word_count, image_count, page_count, snapshot_of, commit_sha, created_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) on conflict do nothing`,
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
            commit ?? 'unknown',
            fm.fetched_at || fm.added_at ? new Date((fm.fetched_at || fm.added_at)!) : new Date(`${e.added}T00:00:00Z`),
          ],
        )
        have.add(e.id)
        report.rowsRecreated++
      }
    }
    return report
  },
}
