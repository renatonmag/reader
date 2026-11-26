// The activity log, `app.wiki_activity`: one row per change to a wiki and per
// lifecycle event. Written by `change()` and the lifecycle functions only.
import type pg from 'pg'
import type { ActivityEntry } from '../../../shared/types'
import { getPool } from '../../utils/db'

interface Row {
  id: string
  wiki_id: string
  at: Date
  kind: ActivityEntry['kind']
  actor: ActivityEntry['actor']
  title: string
  details: Record<string, unknown>
  files: ActivityEntry['files']
}

const toEntry = (r: Row): ActivityEntry => ({
  id: r.id,
  wikiId: r.wiki_id,
  at: r.at.toISOString(),
  kind: r.kind,
  actor: r.actor,
  title: r.title,
  details: r.details,
  files: r.files,
})

/** "Add source: …" cut to the column's 200 characters, on one line. */
export const activityTitle = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 200) || '(untitled)'

/** Inserts the row; with `ignoreExisting` a replayed change doesn't fail on its own row. */
export async function insertActivity(db: pg.Pool | pg.PoolClient, e: ActivityEntry, ignoreExisting = false) {
  const { rowCount } = await db.query(
    `insert into app.wiki_activity (id, wiki_id, at, kind, actor, title, details, files)
     values ($1, $2, $3, $4, $5, $6, $7, $8)${ignoreExisting ? ' on conflict (id) do nothing' : ''}`,
    [e.id, e.wikiId, e.at, e.kind, e.actor, e.title, JSON.stringify(e.details), JSON.stringify(e.files)],
  )
  return (rowCount ?? 0) > 0
}

/** Newest first; `before` is the id of the last entry of the previous page. */
export async function listActivity(wikiId: string, opts: { before?: string; limit?: number } = {}) {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200)
  const { rows } = await getPool().query<Row>(
    `select * from app.wiki_activity a
     where wiki_id = $1
       and ($2::text is null or (a.at, a.id) < (select at, id from app.wiki_activity where id = $2 and wiki_id = $1))
     order by at desc, id desc
     limit $3`,
    [wikiId, opts.before ?? null, limit],
  )
  return rows.map(toEntry)
}
