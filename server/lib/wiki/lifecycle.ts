// Wiki metadata (Postgres `app.wiki`) kept in step with the wiki directories.
// Every query is scoped to an owner id, even with one user (F22 ready).
import path from 'node:path'
import type pg from 'pg'
import type { ActivityEntry, WikiSummary } from '../../../shared/types'
import { blobStore } from '../../utils/blob-store'
import { getPool } from '../../utils/db'
import { slugifyWikiName, uniqueSlug } from '../../utils/wiki-slug'
import { activityTitle, insertActivity } from './activity'
import { WikiError } from './errors'
import { exists, fsyncDir, listDirs, listFiles, move, removeTree, writeAtomic } from './files'
import { removeJournals } from './journal'
import { dataDir, newId, resolveIn, tmpRoot, trashRoot, wikiDir } from './layout'
import { acquireLease } from './lock'

export const MAX_WIKIS = 20
export const TRASH_DAYS = 30

export interface WikiFile {
  path: string
  content: string
}

interface Row {
  id: string
  owner_id: string
  name: string
  slug: string
  template: string
  previous_slugs: string[]
  created_at: Date
  updated_at: Date
  deleted_at: Date | null
}

export type Wiki = Omit<WikiSummary, 'pageCount'>

const toWiki = (r: Row): Wiki => ({
  id: r.id,
  name: r.name,
  slug: r.slug,
  template: r.template,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
})

const db = () => getPool()
const isUniqueViolation = (e: unknown) => (e as { code?: string }).code === '23505'

/** Markdown files under `wiki/`. */
export function pageCount(wikiId: string) {
  try {
    return listFiles(wikiDir(wikiId)).filter((p) => p.startsWith('wiki/') && p.endsWith('.md')).length
  } catch {
    return null
  }
}

const summary = (w: Wiki): WikiSummary => ({ ...w, pageCount: pageCount(w.id) })

function event(wikiId: string, kind: ActivityEntry['kind'], title: string, details: Record<string, unknown> = {}, at = new Date()): ActivityEntry {
  return { id: newId(), wikiId, at: at.toISOString(), kind, actor: kind === 'wiki.restored' ? 'system' : 'owner', title: activityTitle(title), details, files: [] }
}

async function inTx<T>(fn: (tx: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await db().connect()
  try {
    await client.query('begin')
    const out = await fn(client)
    await client.query('commit')
    return out
  } catch (e) {
    await client.query('rollback').catch(() => {})
    throw e
  } finally {
    client.release()
  }
}

async function liveSlugs(ownerId: string, exceptId?: string) {
  const { rows } = await db().query<{ slug: string }>(
    'select slug from app.wiki where owner_id = $1 and deleted_at is null and id is distinct from $2',
    [ownerId, exceptId ?? null],
  )
  return new Set(rows.map((r) => r.slug))
}

async function getRow(ownerId: string, id: string) {
  const { rows } = await db().query<Row>('select * from app.wiki where owner_id = $1 and id = $2 and deleted_at is null', [ownerId, id])
  if (!rows[0]) throw new WikiError(404, 'not_found', 'Wiki not found.')
  return rows[0]
}

/** Trashed copies of a wiki, newest first. */
function trashed(id: string) {
  wikiDir(id) // validates id
  return listDirs(trashRoot())
    .filter((n) => new RegExp(`^${id}-\\d+$`).test(n))
    .sort()
    .reverse()
    .map((n) => path.join(trashRoot(), n))
}

/** Writes the files to `.tmp/<id>/` and renames it into place, so a crash never leaves a half-made wiki. */
function writeNewWiki(id: string, files: WikiFile[]) {
  const tmp = path.join(tmpRoot(), id)
  removeTree(tmp)
  try {
    for (const f of files) {
      const abs = resolveIn(tmp, f.path)
      if (!abs) throw new Error(`Invalid seed path: ${JSON.stringify(f.path)}`)
      writeAtomic(tmp, abs, f.content)
    }
    if (!files.length) throw new Error('A wiki needs at least one file.')
    move(tmp, wikiDir(id))
    fsyncDir(dataDir())
  } catch (e) {
    removeTree(tmp)
    throw e
  }
}

export const lifecycle = {
  async list(ownerId: string): Promise<WikiSummary[]> {
    const { rows } = await db().query<Row>(
      'select * from app.wiki where owner_id = $1 and deleted_at is null order by updated_at desc',
      [ownerId],
    )
    return rows.map((r) => summary(toWiki(r)))
  },

  get: async (ownerId: string, id: string) => toWiki(await getRow(ownerId, id)),

  summary,

  /** By current slug, or by a slug it had before a rename (`redirected: true`). */
  async bySlug(ownerId: string, slug: string) {
    const { rows } = await db().query<Row & { current: boolean }>(
      `select *, slug = $2 as current from app.wiki
       where owner_id = $1 and deleted_at is null and (slug = $2 or $2 = any(previous_slugs))
       order by (slug = $2) desc, updated_at desc limit 1`,
      [ownerId, slug],
    )
    if (!rows[0]) throw new WikiError(404, 'not_found', 'Wiki not found.')
    return { wiki: summary(toWiki(rows[0])), redirected: !rows[0].current }
  },

  /**
   * Directory first, then the row and its `wiki.created` entry. If the insert
   * fails the directory is removed; if the process dies in between, the boot
   * sweep reports the orphan directory.
   */
  async create(ownerId: string, input: { name: string; template: string; templateName: string; files: WikiFile[] }): Promise<WikiSummary> {
    const { rows: count } = await db().query<{ n: number }>(
      'select count(*)::int as n from app.wiki where owner_id = $1 and deleted_at is null',
      [ownerId],
    )
    if (count[0]!.n >= MAX_WIKIS) throw new WikiError(409, 'wiki_limit', `You can have up to ${MAX_WIKIS} wikis. Delete one to make room.`)
    const slug = uniqueSlug(slugifyWikiName(input.name), await liveSlugs(ownerId))
    const id = newId()
    const now = new Date()
    writeNewWiki(id, input.files)
    try {
      const row = await inTx(async (tx) => {
        const { rows } = await tx.query<Row>(
          `insert into app.wiki (id, owner_id, name, slug, template, created_at, updated_at)
           values ($1, $2, $3, $4, $5, $6, $6) returning *`,
          [id, ownerId, input.name, slug, input.template, now],
        )
        await insertActivity(tx, {
          ...event(id, 'wiki.created', `Create wiki from template ${input.templateName}`, { template: input.template }, now),
          files: input.files.map((f) => ({ path: f.path, op: 'add' as const })),
        })
        return rows[0]!
      })
      return summary(toWiki(row))
    } catch (e) {
      removeTree(wikiDir(id))
      if (isUniqueViolation(e)) throw new WikiError(409, 'slug_taken', 'A wiki with that name was just created. Try again.', 'name')
      throw e
    }
  },

  /** Name and slug only; the files are never touched. The old slug keeps redirecting. */
  async rename(ownerId: string, id: string, name: string): Promise<WikiSummary> {
    const row = await getRow(ownerId, id)
    if (row.name === name) return summary(toWiki(row))
    const base = slugifyWikiName(name)
    const slug = base === row.slug ? row.slug : uniqueSlug(base, await liveSlugs(ownerId, id))
    const previous = slug === row.slug ? row.previous_slugs : [...new Set([...row.previous_slugs, row.slug])].filter((s) => s !== slug)
    try {
      const updated = await inTx(async (tx) => {
        const { rows } = await tx.query<Row>(
          `update app.wiki set name = $3, slug = $4, previous_slugs = $5, updated_at = now()
           where owner_id = $1 and id = $2 and deleted_at is null returning *`,
          [ownerId, id, name, slug, previous],
        )
        await insertActivity(tx, event(id, 'wiki.renamed', `Renamed to "${name}"`, { from: row.name, to: name }))
        return rows[0]!
      })
      return summary(toWiki(updated))
    } catch (e) {
      if (isUniqueViolation(e)) throw new WikiError(409, 'slug_taken', 'Another wiki just took that name. Try again.', 'name')
      throw e
    }
  },

  /**
   * Soft delete: needs the exact name, takes the wiki's lease (so not during
   * an ingest or a run), sets `deleted_at` and moves the directory to the trash.
   */
  async remove(ownerId: string, id: string, confirmName: string) {
    const row = await getRow(ownerId, id)
    if (confirmName.trim() !== row.name) throw new WikiError(400, 'confirm_mismatch', 'The name you typed does not match.', 'confirmName')
    const lease = await acquireLease(id, { kind: 'edit' })
    try {
      await db().query('update app.wiki set deleted_at = now() where id = $1', [id])
      try {
        move(wikiDir(id), path.join(trashRoot(), `${id}-${Math.floor(Date.now() / 1000)}`))
      } catch (e) {
        await db().query('update app.wiki set deleted_at = null where id = $1', [id])
        throw e
      }
      await insertActivity(db(), event(id, 'wiki.deleted', `Deleted "${row.name}"`))
    } finally {
      await lease.release()
    }
    return toWiki(row)
  },

  /** Ids of every live wiki (boot sweeps). */
  async liveIds() {
    const { rows } = await db().query<{ id: string }>('select id from app.wiki where deleted_at is null')
    return rows.map((r) => r.id)
  },

  /** CLI: brings back a trashed wiki by id or (last) slug. Re-slugs if taken. */
  async restore(idOrSlug: string): Promise<Wiki> {
    const { rows } = await db().query<Row>(
      `select * from app.wiki where deleted_at is not null and (id = $1 or slug = $1)
       order by deleted_at desc limit 1`,
      [idOrSlug],
    )
    const row = rows[0]
    if (!row) throw new WikiError(404, 'not_found', `No deleted wiki matches "${idOrSlug}".`)
    const [latest] = trashed(row.id)
    if (!latest) throw new WikiError(404, 'not_found', `Wiki ${row.id} has no copy in the trash.`)
    if (exists(wikiDir(row.id))) throw new WikiError(409, 'exists', `A directory for wiki ${row.id} already exists.`)
    const slug = uniqueSlug(row.slug, await liveSlugs(row.owner_id))
    move(latest, wikiDir(row.id))
    const updated = await inTx(async (tx) => {
      const { rows: u } = await tx.query<Row>('update app.wiki set deleted_at = null, slug = $2, updated_at = now() where id = $1 returning *', [
        row.id,
        slug,
      ])
      await insertActivity(tx, event(row.id, 'wiki.restored', `Restored "${row.name}"`))
      return u[0]!
    })
    return toWiki(updated)
  },

  /** CLI: wikis deleted more than `days` ago, which `purge` would remove. */
  async expired(days = TRASH_DAYS) {
    const { rows } = await db().query<Row>(
      `select * from app.wiki where deleted_at is not null and deleted_at < now() - make_interval(days => $1)
       order by deleted_at`,
      [days],
    )
    return rows.map((r) => ({ ...toWiki(r), deletedAt: r.deleted_at!.toISOString() }))
  },

  /** CLI: permanently removes a deleted wiki's trashed copies, blobs, journal and row (its activity goes with it). */
  async purge(id: string) {
    const { rows } = await db().query<Row>('select * from app.wiki where id = $1 and deleted_at is not null', [id])
    if (!rows[0]) throw new WikiError(404, 'not_found', `Wiki ${id} is not in the trash.`)
    for (const p of trashed(id)) {
      if (path.dirname(p) !== trashRoot()) throw new Error(`Refusing to purge outside the trash: ${p}`)
      removeTree(p)
    }
    removeJournals(id)
    await blobStore.deletePrefix(id)
    await db().query('delete from app.wiki where id = $1 and deleted_at is not null', [id])
  },

  /** Boot check: directories without a row, and live rows without a directory. */
  async orphans(dirIds: string[]) {
    const { rows } = await db().query<{ id: string; deleted_at: Date | null }>('select id, deleted_at from app.wiki')
    const live = new Set(rows.filter((r) => !r.deleted_at).map((r) => r.id))
    const known = new Set(rows.map((r) => r.id))
    const present = new Set(dirIds)
    return {
      dirsWithoutRow: dirIds.filter((id) => !known.has(id)),
      rowsWithoutDir: [...live].filter((id) => !present.has(id)),
    }
  },
}
