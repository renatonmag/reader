// Wiki metadata (Postgres `app.wiki`) kept in step with the repos on disk.
// Every query is scoped to an owner id, even with one user (F22 ready).
// Plain imports only (no Nitro auto-imports): the CLI scripts use this too.
import { randomBytes } from 'node:crypto'
import type { WikiSummary } from '../../shared/types'
import { getPool } from './db'
import { blobStore } from './blob-store'
import { isWikiLocked } from './wiki-locks'
import { wikiRepo, type RepoFile } from './wiki-repo'
import { slugifyWikiName, uniqueSlug } from './wiki-slug'

export const MAX_WIKIS = 20
export const TRASH_DAYS = 30

/** An expected failure with an HTTP status and a stable error code. */
export class WikiError extends Error {
  /** Extra fields for the error body, e.g. the earlier source on `duplicate`. */
  extra?: Record<string, unknown>
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly field?: string,
  ) {
    super(message)
  }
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

/** 12 chars of [a-z0-9]; the only thing a repo path is built from. */
function newId() {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
  const bytes = randomBytes(12)
  return [...bytes].map((b) => alphabet[b % alphabet.length]).join('')
}

const db = () => getPool()

async function liveSlugs(ownerId: string, exceptId?: string) {
  const { rows } = await db().query<{ slug: string }>(
    'select slug from app.wiki where owner_id = $1 and deleted_at is null and id is distinct from $2',
    [ownerId, exceptId ?? null],
  )
  return new Set(rows.map((r) => r.slug))
}

async function getRow(ownerId: string, id: string) {
  const { rows } = await db().query<Row>(
    'select * from app.wiki where owner_id = $1 and id = $2 and deleted_at is null',
    [ownerId, id],
  )
  if (!rows[0]) throw new WikiError(404, 'not_found', 'Wiki not found.')
  return rows[0]
}

const isUniqueViolation = (e: unknown) => (e as { code?: string }).code === '23505'

export const wikiStore = {
  async list(ownerId: string) {
    const { rows } = await db().query<Row>(
      'select * from app.wiki where owner_id = $1 and deleted_at is null order by updated_at desc',
      [ownerId],
    )
    return rows.map(toWiki)
  },

  get: async (ownerId: string, id: string) => toWiki(await getRow(ownerId, id)),

  /** By current slug, or by a slug it had before a rename (`redirected: true`). */
  async bySlug(ownerId: string, slug: string) {
    const { rows } = await db().query<Row & { current: boolean }>(
      `select *, slug = $2 as current from app.wiki
       where owner_id = $1 and deleted_at is null and (slug = $2 or $2 = any(previous_slugs))
       order by (slug = $2) desc, updated_at desc limit 1`,
      [ownerId, slug],
    )
    if (!rows[0]) throw new WikiError(404, 'not_found', 'Wiki not found.')
    return { wiki: toWiki(rows[0]), redirected: !rows[0].current }
  },

  /**
   * Repo first, then the row. If the insert fails the repo is removed; if the
   * process dies in between, the boot sweep reports the orphan repo.
   */
  async create(ownerId: string, input: { name: string; template: string }, files: (name: string) => RepoFile[], message: string) {
    const { rows: count } = await db().query<{ n: number }>(
      'select count(*)::int as n from app.wiki where owner_id = $1 and deleted_at is null',
      [ownerId],
    )
    if (count[0]!.n >= MAX_WIKIS) {
      throw new WikiError(409, 'wiki_limit', `You can have up to ${MAX_WIKIS} wikis. Delete one to make room.`)
    }
    const slug = uniqueSlug(slugifyWikiName(input.name), await liveSlugs(ownerId))
    const id = newId()
    const now = new Date()
    await wikiRepo.create(id, files(input.name), message, now)
    try {
      const { rows } = await db().query<Row>(
        `insert into app.wiki (id, owner_id, name, slug, template, created_at, updated_at)
         values ($1, $2, $3, $4, $5, $6, $6) returning *`,
        [id, ownerId, input.name, slug, input.template, now],
      )
      return toWiki(rows[0]!)
    } catch (e) {
      await wikiRepo.purgeLive(id)
      if (isUniqueViolation(e)) throw new WikiError(409, 'slug_taken', 'A wiki with that name was just created. Try again.', 'name')
      throw e
    }
  },

  /** Name and slug only; the repo is never touched. The old slug keeps redirecting. */
  async rename(ownerId: string, id: string, name: string) {
    const row = await getRow(ownerId, id)
    if (row.name === name) return toWiki(row)
    const base = slugifyWikiName(name)
    const slug = base === row.slug ? row.slug : uniqueSlug(base, await liveSlugs(ownerId, id))
    const previous = slug === row.slug ? row.previous_slugs : [...new Set([...row.previous_slugs, row.slug])].filter((s) => s !== slug)
    try {
      const { rows } = await db().query<Row>(
        `update app.wiki set name = $3, slug = $4, previous_slugs = $5, updated_at = now()
         where owner_id = $1 and id = $2 and deleted_at is null returning *`,
        [ownerId, id, name, slug, previous],
      )
      return toWiki(rows[0]!)
    } catch (e) {
      if (isUniqueViolation(e)) throw new WikiError(409, 'slug_taken', 'Another wiki just took that name. Try again.', 'name')
      throw e
    }
  },

  /** Soft delete: needs the exact name, sets `deleted_at`, moves the repo to the trash. */
  async remove(ownerId: string, id: string, confirmName: string) {
    const row = await getRow(ownerId, id)
    if (confirmName.trim() !== row.name) {
      throw new WikiError(400, 'confirm_mismatch', 'The name you typed does not match.', 'confirmName')
    }
    // An ingest (F3) or, later, an agent run (F6) holds the wiki's lock.
    if (isWikiLocked(id)) throw new WikiError(409, 'run_active', 'A source is being added to this wiki. Try again when it finishes.')
    await db().query('update app.wiki set deleted_at = now() where id = $1', [id])
    try {
      await wikiRepo.trash(id)
    } catch (e) {
      await db().query('update app.wiki set deleted_at = null where id = $1', [id])
      throw e
    }
    return toWiki(row)
  },

  /** Ids of every live wiki (boot sweeps). */
  async liveIds() {
    const { rows } = await db().query<{ id: string }>('select id from app.wiki where deleted_at is null')
    return rows.map((r) => r.id)
  },

  /** CLI: brings back a trashed wiki by id or (last) slug. Re-slugs if taken. */
  async restore(idOrSlug: string) {
    const { rows } = await db().query<Row>(
      `select * from app.wiki where deleted_at is not null and (id = $1 or slug = $1)
       order by deleted_at desc limit 1`,
      [idOrSlug],
    )
    const row = rows[0]
    if (!row) throw new WikiError(404, 'not_found', `No deleted wiki matches "${idOrSlug}".`)
    const slug = uniqueSlug(row.slug, await liveSlugs(row.owner_id))
    await wikiRepo.restore(row.id)
    const { rows: updated } = await db().query<Row>(
      'update app.wiki set deleted_at = null, slug = $2, updated_at = now() where id = $1 returning *',
      [row.id, slug],
    )
    return toWiki(updated[0]!)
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

  /** CLI: permanently removes a deleted wiki's trashed repos and its row. */
  async purge(id: string) {
    const { rows } = await db().query<Row>('select * from app.wiki where id = $1 and deleted_at is not null', [id])
    if (!rows[0]) throw new WikiError(404, 'not_found', `Wiki ${id} is not in the trash.`)
    for (const p of await wikiRepo.trashed(id)) await wikiRepo.purge(p)
    await blobStore.deletePrefix(id)
    await db().query('delete from app.wiki where id = $1 and deleted_at is not null', [id])
  },

  /** Boot check: repos without a row, and live rows without a repo. */
  async orphans(repoIds: string[]) {
    const { rows } = await db().query<{ id: string; deleted_at: Date | null }>('select id, deleted_at from app.wiki')
    const live = new Set(rows.filter((r) => !r.deleted_at).map((r) => r.id))
    const known = new Set(rows.map((r) => r.id))
    const present = new Set(repoIds)
    return {
      reposWithoutRow: repoIds.filter((id) => !known.has(id)),
      rowsWithoutRepo: [...live].filter((id) => !present.has(id)),
    }
  },
}
