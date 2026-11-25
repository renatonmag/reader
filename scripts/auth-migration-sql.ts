// Prints the SQL Better Auth needs to bring DATABASE_URL's `app` schema up to
// date with server/utils/auth.ts. Paste the output into a new file in
// supabase/migrations/ (see the existing *_better_auth.sql for the wrapper:
// schema, RLS on, no Data API access).
//
//   npm run auth:sql
import { getMigrations } from 'better-auth/db/migration'
import { getAuth } from '../server/utils/auth'
import { closePool, getPool } from '../server/utils/db'

await getPool().query('create schema if not exists app')
const { compileMigrations, toBeCreated, toBeAdded } = await getMigrations(getAuth().options)
if (!toBeCreated.length && !toBeAdded.length) {
  console.error('-- Schema is up to date.')
} else {
  console.log(await compileMigrations())
}
await closePool()
