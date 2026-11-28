// The owner's edits to wiki pages, index.md and SCHEMA.md, driven through
// server/utils/pages.ts with a temp WIKI_DATA_DIR and the local Supabase
// Postgres. Needs `npm run db:start` and the migrations.
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const tmp = mkdtempSync(path.join(os.tmpdir(), 'page-edit-test-'))
process.env.WIKI_DATA_DIR = path.join(tmp, 'wikis')
process.env.BLOB_DATA_DIR = path.join(tmp, 'blobs')

const { getPool, closePool } = await import('../../server/utils/db')
const { wikis, wikiAt, prepareSync } = await import('../../server/lib/wiki')
const { savePage, fileHash, isOwnerEditable } = await import('../../server/utils/pages')

const OWNER = 'pageedittestowner0'
const db = () => getPool()
const PAGE = '---\ntitle: "Cats"\n---\n# Cats\n\nOld text.\n'

async function makeWiki(name: string) {
  const w = await wikis.create(OWNER, {
    name,
    template: 'blank',
    templateName: 'Blank',
    files: [
      { path: 'SCHEMA.md', content: '# Schema\n' },
      { path: 'index.md', content: '# Index\n' },
      { path: 'raw/sources.json', content: '[]\n' },
      { path: 'raw/some-url.md', content: '# A source\n' },
      { path: 'wiki/animals/cats.md', content: PAGE },
    ],
  })
  return w.id
}

beforeAll(async () => {
  prepareSync()
  await db().query(`delete from app."user" where id = $1`, [OWNER])
  await db().query(`insert into app."user" (id, name, email, "emailVerified") values ($1, 'Page edit test', 'page-edit-test@localhost', true)`, [OWNER])
})

afterAll(async () => {
  await db().query(`delete from app."user" where id = $1`, [OWNER])
  await closePool()
  rmSync(tmp, { recursive: true, force: true })
})

describe('isOwnerEditable', () => {
  it('allows pages, index and schema, not sources or the manifest', () => {
    expect(isOwnerEditable('wiki/animals/cats.md')).toBe(true)
    expect(isOwnerEditable('index.md')).toBe(true)
    expect(isOwnerEditable('SCHEMA.md')).toBe(true)
    expect(isOwnerEditable('raw/some-url.md')).toBe(false)
    expect(isOwnerEditable('raw/sources.json')).toBe(false)
    expect(isOwnerEditable('wiki/../index.md')).toBe(false)
  })
})

describe('savePage', () => {
  it('keeps the front matter, writes the body and folds saves into one page.edited row', async () => {
    const id = await makeWiki('Edit pages')
    const p = 'wiki/animals/cats.md'
    const r1 = await savePage(id, { path: p, markdown: '# Cats\n\nNew text.\n', base: fileHash(PAGE) })
    expect(await wikiAt(id).read(p)).toBe('---\ntitle: "Cats"\n---\n# Cats\n\nNew text.\n')
    const r2 = await savePage(id, { path: p, markdown: '# Cats\n\nNewer.\n', base: r1.hash })
    expect(r2.hash).toBe(fileHash((await wikiAt(id).read(p))!))
    const rows = (await wikiAt(id).activity({ limit: 50 })).filter((a) => a.kind === 'page.edited')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ actor: 'owner', details: { path: p, saves: 2 }, files: [{ path: p, op: 'update' }] })
  })

  it('edits index.md and SCHEMA.md', async () => {
    const id = await makeWiki('Edit index')
    await savePage(id, { path: 'index.md', markdown: '# Index\n\n- cats\n', base: fileHash('# Index\n') })
    await savePage(id, { path: 'SCHEMA.md', markdown: '# Schema v2\n', base: fileHash('# Schema\n') })
    expect(await wikiAt(id).read('index.md')).toBe('# Index\n\n- cats\n')
    expect(await wikiAt(id).read('SCHEMA.md')).toBe('# Schema v2\n')
  })

  it('reports a conflict with the current hash when the file moved on', async () => {
    const id = await makeWiki('Conflict')
    await expect(savePage(id, { path: 'index.md', markdown: 'x\n', base: fileHash('something else') })).rejects.toMatchObject({
      status: 409,
      code: 'conflict',
      extra: { hash: fileHash('# Index\n') },
    })
  })

  it('refuses sources and missing pages', async () => {
    const id = await makeWiki('Refuse')
    await expect(savePage(id, { path: 'raw/some-url.md', markdown: 'x', base: fileHash('# A source\n') })).rejects.toMatchObject({ code: 'not_editable' })
    await expect(savePage(id, { path: 'wiki/nope.md', markdown: 'x', base: fileHash('') })).rejects.toMatchObject({ code: 'not_found' })
  })
})

describe('unescapeWikilinks', () => {
  it('undoes the editor’s escaping of [[wikilinks]] only', async () => {
    const { unescapeWikilinks } = await import('../../server/utils/pages')
    expect(unescapeWikilinks('See \\[\\[cats]] and \\[\\[dogs\\]\\].')).toBe('See [[cats]] and [[dogs]].')
    expect(unescapeWikilinks('A \\[link] and [x](y)')).toBe('A \\[link] and [x](y)')
  })
})
