import pg from 'pg'

let pool: pg.Pool | undefined

/**
 * The one Postgres pool (Supabase). Use the direct connection or the session
 * pooler (port 5432), not the transaction pooler: this is a long-lived server.
 *
 * Every connection uses the `app` schema first, where the Better Auth tables
 * (and later the app's own tables) live, apart from Supabase's `auth` schema.
 */
export function getPool(connectionString = process.env.DATABASE_URL) {
  pool ??= new pg.Pool({
    connectionString,
    max: 5,
    options: '-c search_path=app,public',
  })
  return pool
}

export async function closePool() {
  await pool?.end()
  pool = undefined
}
