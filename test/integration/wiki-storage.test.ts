// Wiki storage without git (docs/PRD Wiki Storage Without Git.md): the
// library's lifecycle, lease, change, run stage, activity log and boot
// checks, with a temp WIKI_DATA_DIR and the local Supabase Postgres.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const tmp = mkdtempSync(path.join(os.tmpdir(), 'wiki-storage-test-'))
process.env.WIKI_DATA_DIR = path.join(tmp, 'wikis')
process.env.BLOB_DATA_DIR = path.join(tmp, 'blobs')

const { getPool, closePool } = await import('../../server/utils/db')
const { wikis, wikiAt, prepareSync, sweepWikiData, LEASE, ChangeRuleError } = await import('../../server/lib/wiki')

const OWNER = 'wstestowner0'
const db = () => getPool()
const dataDir = () => process.env.WIKI_DATA_DIR!

const files = [
  { path: 'SCHEMA.md', content: '# Schema\n' },
  { path: 'index.md', content: '# Index\n' },
  { path: 'wiki/welcome.md', content: '# Welcome\n' },
  { path: 'raw/sources.json', content: '[]\n' },
]
const makeWiki = async (name: string) => (await wikis.create(OWNER, { name, template: 'blank', templateName: 'Blank', files })).id
const kinds = async (id: string) => (await wikiAt(id).activity({ limit: 200 })).map((a) => a.kind)

beforeAll(async () => {
  prepareSync()
  await db().query(`delete from app."user" where id = $1`, [OWNER])
  await db().query(`insert into app."user" (id, name, email, "emailVerified") values ($1, 'Storage test', 'ws-test@localhost', true)`, [OWNER])
})

afterAll(async () => {
  await db().query(`delete from app."user" where id = $1`, [OWNER])
  await closePool()
  rmSync(tmp, { recursive: true, force: true })
})

describe('lifecycle', () => {
  it('creates a plain directory with the files and logs every lifecycle event', async () => {
    const id = await makeWiki('Lifecycle')
    expect(readdirSync(path.join(dataDir(), id)).sort()).toEqual(['SCHEMA.md', 'index.md', 'raw', 'wiki'])
    expect(await wikiAt(id).tree()).toEqual(['SCHEMA.md', 'index.md', 'raw/sources.json', 'wiki/welcome.md'])
    expect(readdirSync(path.join(dataDir(), '.tmp'))).toEqual([])

    const renamed = await wikis.rename(OWNER, id, 'Lifecycle two')
    expect(renamed).toMatchObject({ slug: 'lifecycle-two', pageCount: 1 })
    await wikis.remove(OWNER, id, 'Lifecycle two')
    expect(existsSync(path.join(dataDir(), id))).toBe(false)
    expect(readdirSync(path.join(dataDir(), '.trash')).some((n) => n.startsWith(`${id}-`))).toBe(true)
    await wikis.restore(id)
    expect(await wikiAt(id).read('wiki/welcome.md')).toBe('# Welcome\n')
    expect(await kinds(id)).toEqual(['wiki.restored', 'wiki.deleted', 'wiki.renamed', 'wiki.created'])
    const [, , rename] = await wikiAt(id).activity()
    expect(rename!.details).toEqual({ from: 'Lifecycle', to: 'Lifecycle two' })
  })

  it('removes the directory when the row insert fails', async () => {
    const before = readdirSync(dataDir()).filter((n) => /^[a-z0-9]{12}$/.test(n)).length
    await expect(wikis.create('no-such-owner', { name: 'Orphan', template: 'blank', templateName: 'Blank', files })).rejects.toThrow()
    expect(readdirSync(dataDir()).filter((n) => /^[a-z0-9]{12}$/.test(n)).length).toBe(before)
  })
})

describe('reads', () => {
  it('reads only plain files inside the wiki', async () => {
    const id = await makeWiki('Reads')
    const w = wikiAt(id)
    for (const p of ['../../etc/passwd', '/etc/passwd', 'wiki/../../x', '.journal', 'missing.md']) expect(await w.read(p)).toBeNull()
    // A symlink planted in the directory is neither listed nor followed.
    const secret = path.join(tmp, 'secret.md')
    writeFileSync(secret, 'secret')
    symlinkSync(secret, path.join(dataDir(), id, 'wiki', 'link.md'))
    expect(await w.read('wiki/link.md')).toBeNull()
    expect(await w.tree()).not.toContain('wiki/link.md')
    symlinkSync(path.dirname(secret), path.join(dataDir(), id, 'wiki', 'dir'))
    expect(await w.read('wiki/dir/secret.md')).toBeNull()
  })
})

describe('changes', () => {
  it('an owner edit is one change with its files listed, and needs the lease', async () => {
    const id = await makeWiki('Edits')
    const w = wikiAt(id)
    const lease = await w.lock({ kind: 'edit' })
    const entry = await w.change(lease, {
      kind: 'page.edited',
      actor: 'owner',
      title: 'Edit welcome',
      put: [
        { path: 'wiki/welcome.md', content: '# Hello\n' },
        { path: 'wiki/topics/new-page.md', content: '# New\n' },
      ],
    })
    expect(entry.files).toEqual([
      { path: 'wiki/welcome.md', op: 'update' },
      { path: 'wiki/topics/new-page.md', op: 'add' },
    ])
    const removed = await w.change(lease, { kind: 'page.edited', actor: 'owner', title: 'Remove page', delete: ['wiki/topics/new-page.md'] })
    expect(removed.files).toEqual([{ path: 'wiki/topics/new-page.md', op: 'delete' }])
    // The emptied folder goes too.
    expect(existsSync(path.join(dataDir(), id, 'wiki', 'topics'))).toBe(false)
    await lease.release()
    await expect(w.change(lease, { kind: 'page.edited', actor: 'owner', title: 'x', put: [{ path: 'wiki/a.md', content: 'x' }] })).rejects.toMatchObject({
      status: 409,
    })
    await expect(
      w.change(await w.lock({ kind: 'edit' }), { kind: 'page.edited', actor: 'owner', title: 'x', put: [{ path: 'raw/x.md', content: 'x' }] }),
    ).rejects.toBeInstanceOf(ChangeRuleError)
  })
})

describe('lease', () => {
  it('one holder at a time, across holders; busy vs run_active', async () => {
    const id = await makeWiki('Lease')
    const w = wikiAt(id)
    const first = await w.lock({ kind: 'ingest' })
    await expect(w.lock({ kind: 'edit' })).rejects.toMatchObject({ status: 409, code: 'busy', extra: { holder: 'ingest' } })
    expect(await w.holder()).toBe('ingest')
    await first.release()
    await first.release() // idempotent
    const run = await w.lock({ kind: 'run' })
    await expect(w.lock({ kind: 'ingest' })).rejects.toMatchObject({ code: 'run_active', extra: { holder: 'run' } })
    await run.release()
    expect(await w.holder()).toBeNull()
    // Concurrent acquires: exactly one wins.
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => w.lock({ kind: 'edit' })))
    const won = results.filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof w.lock>>> => r.status === 'fulfilled')
    expect(won).toHaveLength(1)
    await won[0]!.value.release()
  })

  it('an expired lease can be taken over, and its old holder can no longer change anything', async () => {
    const id = await makeWiki('Lease expiry')
    const w = wikiAt(id)
    const saved = { ...LEASE }
    Object.assign(LEASE, { ttlMs: 300, heartbeatMs: 60_000 }) // no heartbeat in time
    try {
      const stale = await w.lock({ kind: 'ingest' })
      await new Promise((r) => setTimeout(r, 450))
      Object.assign(LEASE, saved)
      const fresh = await w.lock({ kind: 'edit' })
      await expect(
        w.change(stale, { kind: 'page.edited', actor: 'owner', title: 'x', put: [{ path: 'wiki/a.md', content: 'x' }] }),
      ).rejects.toMatchObject({ status: 409 })
      expect(await w.read('wiki/a.md')).toBeNull()
      await stale.release() // doesn't remove the new holder's row
      expect(await w.holder()).toBe('edit')
      await fresh.release()
    } finally {
      Object.assign(LEASE, saved)
    }
  })

  it('a heartbeat keeps the lease; a lost lease aborts its signal', async () => {
    const id = await makeWiki('Lease heartbeat')
    const w = wikiAt(id)
    const saved = { ...LEASE }
    Object.assign(LEASE, { ttlMs: 400, heartbeatMs: 100 })
    try {
      const lease = await w.lock({ kind: 'run' })
      await new Promise((r) => setTimeout(r, 700))
      expect(await w.holder()).toBe('run')
      expect(lease.signal.aborted).toBe(false)
      await db().query('delete from app.wiki_lock where wiki_id = $1', [id]) // taken away
      await new Promise((r) => setTimeout(r, 250))
      expect(lease.signal.aborted).toBe(true)
      await lease.release()
    } finally {
      Object.assign(LEASE, saved)
    }
  })
})

describe('run stage (F6)', () => {
  it('stages writes, reads through them, and applies them as one run.applied change', async () => {
    const id = await makeWiki('Run stage')
    const w = wikiAt(id)
    const lease = await w.lock({ kind: 'run', id: 'runrunrunrun' })
    const stage = w.stage(lease, 'runrunrunrun')
    await stage.put('wiki/topic.md', '# Topic\n')
    await stage.put('index.md', '# Index\n\n- [[topic]]\n')
    await stage.delete('wiki/welcome.md')
    // The run sees its own writes; the live wiki doesn't change yet.
    expect(await stage.read('wiki/topic.md')).toBe('# Topic\n')
    expect(await stage.read('wiki/welcome.md')).toBeNull()
    expect(await stage.tree()).toEqual(['SCHEMA.md', 'index.md', 'raw/sources.json', 'wiki/topic.md'])
    expect(await w.read('wiki/topic.md')).toBeNull()
    expect(await w.read('wiki/welcome.md')).toBe('# Welcome\n')
    // The agent's rules apply at the tool call.
    await expect(stage.put('raw/x.md', 'x')).rejects.toBeInstanceOf(ChangeRuleError)
    await expect(stage.put('SCHEMA.md', 'x')).rejects.toBeInstanceOf(ChangeRuleError)
    await expect(stage.delete('wiki/missing.md')).rejects.toBeInstanceOf(ChangeRuleError)

    const entry = await stage.apply('Ingest: added Topic', { operation: 'ingest' })
    expect(entry).toMatchObject({ kind: 'run.applied', actor: 'agent', title: 'Ingest: added Topic', details: { runId: 'runrunrunrun', operation: 'ingest' } })
    expect(entry!.files).toEqual(
      expect.arrayContaining([
        { path: 'wiki/topic.md', op: 'add' },
        { path: 'index.md', op: 'update' },
        { path: 'wiki/welcome.md', op: 'delete' },
      ]),
    )
    expect(await w.tree()).toEqual(['SCHEMA.md', 'index.md', 'raw/sources.json', 'wiki/topic.md'])
    expect(existsSync(path.join(dataDir(), '.runs', 'runrunrunrun'))).toBe(false)
    await lease.release()
  })

  it('a discarded run changes nothing and is logged', async () => {
    const id = await makeWiki('Run discard')
    const w = wikiAt(id)
    const lease = await w.lock({ kind: 'run', id: 'discardrun01' })
    const stage = w.stage(lease, 'discardrun01')
    await stage.put('wiki/x.md', '# X\n')
    await stage.discard('Cancelled by the owner.')
    expect(await w.tree()).toEqual(['SCHEMA.md', 'index.md', 'raw/sources.json', 'wiki/welcome.md'])
    const [last] = await w.activity()
    expect(last).toMatchObject({ kind: 'run.discarded', title: 'Cancelled by the owner.', files: [] })
    await lease.release()
    const edit = await w.lock({ kind: 'edit' })
    expect(() => w.stage(edit, 'discardrun02')).toThrow(/run lease/)
    await edit.release()
  })
})

describe('activity', () => {
  it('pages newest first with before', async () => {
    const id = await makeWiki('Paging')
    for (let i = 0; i < 4; i++) await wikis.rename(OWNER, id, `Paging ${i}`)
    const page1 = await wikiAt(id).activity({ limit: 2 })
    const page2 = await wikiAt(id).activity({ limit: 2, before: page1.at(-1)!.id })
    const page3 = await wikiAt(id).activity({ limit: 2, before: page2.at(-1)!.id })
    expect([...page1, ...page2, ...page3].map((a) => a.title)).toEqual([
      'Renamed to "Paging 3"',
      'Renamed to "Paging 2"',
      'Renamed to "Paging 1"',
      'Renamed to "Paging 0"',
      'Create wiki from template Blank',
    ])
  })
})

describe('boot', () => {
  it('removes half-made wikis and stale run stages, and refuses leftover git repos', async () => {
    mkdirSync(path.join(dataDir(), '.tmp', 'halfmadewiki', 'wiki'), { recursive: true })
    mkdirSync(path.join(dataDir(), '.runs', 'stalerun0001', 'put'), { recursive: true })
    const prepared = prepareSync()
    expect(readdirSync(path.join(dataDir(), '.tmp'))).toEqual([])
    expect((await sweepWikiData(prepared)).stagesRemoved).toBe(1)

    mkdirSync(path.join(dataDir(), 'abcdefghijkl.git'))
    expect(() => prepareSync()).toThrow(/Existing data/)
    rmSync(path.join(dataDir(), 'abcdefghijkl.git'), { recursive: true })
    mkdirSync(path.join(dataDir(), '.trash', 'abcdefghijkl-1.git'), { recursive: true })
    expect(() => prepareSync()).toThrow(/git repos/)
    rmSync(path.join(dataDir(), '.trash', 'abcdefghijkl-1.git'), { recursive: true })
    expect(() => prepareSync()).not.toThrow()
  })
})
