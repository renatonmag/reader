// F5 acceptance criteria, driven through server/utils/ingest/text.ts with a
// temp WIKI_DATA_DIR and the local Supabase Postgres. Needs `npm run db:start`
// and the migrations.
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const tmp = mkdtempSync(path.join(os.tmpdir(), 'f5-test-'))
process.env.WIKI_DATA_DIR = path.join(tmp, 'wikis')
process.env.BLOB_DATA_DIR = path.join(tmp, 'blobs')

const { getPool, closePool } = await import('../../server/utils/db')
const { wikis, wikiAt, prepareSync, ChangeRuleError } = await import('../../server/lib/wiki')
const { sourceStore, readManifest } = await import('../../server/utils/sources')
const { createTextSource, saveTextSource, deleteTextSource } = await import('../../server/utils/ingest/text')
const { EDIT_SESSION_MS } = await import('../../server/lib/wiki/changes')

const OWNER = 'f5testowner0'
const db = () => getPool()

async function makeWiki(name: string) {
  const w = await wikis.create(OWNER, {
    name,
    template: 'blank',
    templateName: 'Blank',
    files: [
      { path: 'SCHEMA.md', content: '# Schema\n' },
      { path: 'index.md', content: '# Index\n' },
      { path: 'raw/sources.json', content: '[]\n' },
    ],
  })
  return w.id
}

const activity = (id: string) => wikiAt(id).activity({ limit: 200 })
const sourceRows = async (id: string) => Number((await db().query('select count(*) from app.source where wiki_id = $1', [id])).rows[0].count)

async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toMatchObject({ code })
}

beforeAll(async () => {
  prepareSync()
  await db().query(`delete from app."user" where id = $1`, [OWNER])
  await db().query(`insert into app."user" (id, name, email, "emailVerified") values ($1, 'F5 test', 'f5-test@localhost', true)`, [OWNER])
})

afterAll(async () => {
  await db().query(`delete from app."user" where id = $1`, [OWNER])
  await closePool()
  rmSync(tmp, { recursive: true, force: true })
})

describe('new page', () => {
  it('creates the file, the manifest line, the row and one source.added at once', async () => {
    const id = await makeWiki('New page')
    const now = new Date('2026-11-26T14:02:11Z')
    const s = await createTextSource(id, {}, now)
    expect(s).toMatchObject({ kind: 'text', path: 'raw/text-2026-11-26.md', title: 'Untitled', wordCount: 0, revision: 1 })
    const file = await wikiAt(id).read(s.path)
    expect(file).toBe(
      '---\nsource_id: "' + s.id + '"\nkind: "text"\ntitle: "Untitled"\nadded_at: "2026-11-26T14:02:11Z"\nword_count: 0\nsnapshot_of: null\n---\n#\n',
    )
    expect(await readManifest(id)).toEqual([{ id: s.id, kind: 'text', path: s.path, title: 'Untitled', assets: [], added: '2026-11-26' }])
    const added = (await activity(id)).find((a) => a.kind === 'source.added')
    expect(added).toMatchObject({ actor: 'owner', title: 'Add source: Untitled', details: { sourceId: s.id, kind: 'text' } })
    expect(added!.files).toEqual([
      { path: s.path, op: 'add' },
      { path: 'raw/sources.json', op: 'update' },
    ])
    // A second page on the same day gets its own file.
    expect((await createTextSource(id, {}, now)).path).toBe('raw/text-2026-11-26-2.md')
  })
})

describe('saving', () => {
  it('writes the cleaned text, renames the title in the manifest, and merges a session into one row', async () => {
    const id = await makeWiki('Saving')
    const s = await createTextSource(id)
    let revision = s.revision
    const t0 = Date.now()
    for (let i = 1; i <= 30; i++) {
      const r = await saveTextSource(
        id,
        s.id,
        { markdown: `# Pricing notes\n\nDraft ${i} with [a link](https://x.com/?utm_source=a&k=1) <b>bold</b>\n`, revision },
        new Date(t0 + i * 2000),
      )
      revision = r.revision
      expect(r.title).toBe('Pricing notes')
    }
    expect(revision).toBe(31)
    const file = (await wikiAt(id).read(s.path))!
    expect(file).toContain('title: "Pricing notes"')
    expect(file).toContain('word_count: 6')
    expect(file.endsWith('# Pricing notes\n\nDraft 30 with [a link](https://x.com/?k=1) bold\n')).toBe(true)
    expect((await readManifest(id))[0]!.title).toBe('Pricing notes')

    const rows = await activity(id)
    const edits = rows.filter((a) => a.kind === 'source.edited')
    expect(edits).toHaveLength(1)
    expect(edits[0]).toMatchObject({ title: 'Edit source: Pricing notes', details: { sourceId: s.id, saves: 30, words: 6 } })
    expect(edits[0]!.files.map((f) => f.path).sort()).toEqual(['raw/sources.json', s.path])

    // After the session window, a new row starts.
    await saveTextSource(id, s.id, { markdown: '# Pricing notes\n\nLater\n', revision }, new Date(t0 + 60_000 + EDIT_SESSION_MS + 1))
    expect((await activity(id)).filter((a) => a.kind === 'source.edited')).toHaveLength(2)
  })

  it('says when the cleanup changed the text, and writes nothing when nothing changed', async () => {
    const id = await makeWiki('Unchanged')
    const s = await createTextSource(id)
    const first = await saveTextSource(id, s.id, { markdown: 'Hello <i>there</i>\n', revision: 1 })
    expect(first.cleaned).toBe('Hello there\n')
    const abs = path.join(process.env.WIKI_DATA_DIR!, id, s.path)
    const mtime = statSync(abs).mtimeMs
    const before = await activity(id)
    const again = await saveTextSource(id, s.id, { markdown: 'Hello there\n', revision: first.revision })
    expect(again.revision).toBe(first.revision)
    expect(again.cleaned).toBeUndefined()
    expect(statSync(abs).mtimeMs).toBe(mtime)
    expect(await activity(id)).toEqual(before)
  })

  it('saves the instruction on the row', async () => {
    const id = await makeWiki('Instruction')
    const s = await createTextSource(id)
    const r = await saveTextSource(id, s.id, { markdown: '#\n', instruction: 'Only pricing matters', revision: 1 })
    expect(r.revision).toBe(2)
    expect((await sourceStore.get(id, s.id))!.instruction).toBe('Only pricing matters')
  })

  it('refuses a stale revision with 409 conflict and the current revision', async () => {
    const id = await makeWiki('Conflict')
    const s = await createTextSource(id)
    await saveTextSource(id, s.id, { markdown: 'Tab one\n', revision: 1 })
    await expect(saveTextSource(id, s.id, { markdown: 'Tab two\n', revision: 1 })).rejects.toMatchObject({
      code: 'conflict',
      extra: { revision: 2 },
    })
    expect(await wikiAt(id).read(s.path)).toContain('Tab one')
    // Overwrite: save again with the current revision.
    await saveTextSource(id, s.id, { markdown: 'Tab two\n', revision: 2 })
    expect(await wikiAt(id).read(s.path)).toContain('Tab two')
  })

  it('reports another source with the same text', async () => {
    const id = await makeWiki('Same text')
    const a = await createTextSource(id)
    const b = await createTextSource(id)
    await saveTextSource(id, a.id, { markdown: '# A\n\nThe same body text\n', revision: 1 })
    const r = await saveTextSource(id, b.id, { markdown: '# B\n\nThe same body text\n', revision: 1 })
    expect(r.sameAs).toMatchObject({ sourceId: a.id, title: 'A' })
  })

  it('refuses over 1 MB and writes nothing', async () => {
    const id = await makeWiki('Too large')
    const s = await createTextSource(id)
    await expectCode(saveTextSource(id, s.id, { markdown: 'word '.repeat(230_000), revision: 1 }), 'too_large')
    expect(await wikiAt(id).read(s.path)).toMatch(/\n#\n$/)
  })

  it('saves wait for the lease: 409 busy while another writer holds it', async () => {
    const id = await makeWiki('Busy')
    const s = await createTextSource(id)
    const lease = await wikiAt(id).lock({ kind: 'ingest' })
    try {
      await expectCode(saveTextSource(id, s.id, { markdown: 'x\n', revision: 1 }), 'busy')
    } finally {
      await lease.release()
    }
    const run = await wikiAt(id).lock({ kind: 'run' })
    try {
      await expectCode(saveTextSource(id, s.id, { markdown: 'x\n', revision: 1 }), 'run_active')
    } finally {
      await run.release()
    }
  })
})

describe('URL and PDF sources stay immutable', () => {
  it('refuses saves and deletes with 422 not_editable, and a crafted change with 422 rule', async () => {
    const id = await makeWiki('Immutable')
    const text = await createTextSource(id)
    // Plant a URL source the way ingest does.
    const lease = await wikiAt(id).lock({ kind: 'ingest' })
    try {
      await sourceStore.addSource(lease, {
        entry: { id: 'urlsource001', kind: 'url', path: 'raw/article.md', title: 'Article', assets: [], added: '2026-11-26' },
        markdown: '---\nkind: "url"\n---\n# Article\n',
        title: 'Add source: Article',
        details: {},
        row: { original: null, title: 'Article', site_name: null, url: 'https://x.com', canonical_url: null, word_count: 1, image_count: 0, instruction: null, snapshot_of: null },
      })
    } finally {
      await lease.release()
    }
    await expectCode(saveTextSource(id, 'urlsource001', { markdown: 'changed', revision: 1 }), 'not_editable')
    await expectCode(deleteTextSource(id, 'urlsource001'), 'not_editable')

    const owner = await wikiAt(id).lock({ kind: 'edit' })
    try {
      await expect(wikiAt(id).change(owner, { kind: 'source.edited', actor: 'owner', title: 'x', put: [{ path: 'raw/article.md', content: 'hacked' }] })).rejects.toBeInstanceOf(
        ChangeRuleError,
      )
      const manifest = (await wikiAt(id).read('raw/sources.json'))!.replace('"title":"Article"', '"title":"Hacked"')
      await expect(
        wikiAt(id).change(owner, {
          kind: 'source.edited',
          actor: 'owner',
          title: 'x',
          put: [
            { path: text.path, content: '#\n' },
            { path: 'raw/sources.json', content: manifest },
          ],
        }),
      ).rejects.toBeInstanceOf(ChangeRuleError)
    } finally {
      await owner.release()
    }
    expect(await wikiAt(id).read('raw/article.md')).toContain('# Article')
  })
})

describe('deleting', () => {
  it('deletes a page with text as one source.deleted change', async () => {
    const id = await makeWiki('Delete')
    const s = await createTextSource(id)
    await saveTextSource(id, s.id, { markdown: '# Keep me\n\nSome text\n', revision: 1 })
    await expectCode(deleteTextSource(id, s.id, { auto: true }), 'not_empty')
    await deleteTextSource(id, s.id)
    expect(await wikiAt(id).read(s.path)).toBeNull()
    expect(await readManifest(id)).toEqual([])
    expect(await sourceRows(id)).toBe(0)
    const [last] = await activity(id)
    expect(last).toMatchObject({ kind: 'source.deleted', title: 'Delete source: Keep me' })
    expect(last!.files).toEqual([
      { path: 'raw/sources.json', op: 'update' },
      { path: s.path, op: 'delete' },
    ])
  })

  it('auto-deletes an empty page and leaves no activity trace', async () => {
    const id = await makeWiki('Auto delete')
    const before = await activity(id)
    const s = await createTextSource(id)
    await deleteTextSource(id, s.id, { auto: true })
    expect(await wikiAt(id).read(s.path)).toBeNull()
    expect(await readManifest(id)).toEqual([])
    expect(await sourceRows(id)).toBe(0)
    expect(await activity(id)).toEqual(before)
  })
})

describe('boot sweep', () => {
  it('rebuilds a text row with its hash and last save from the file', async () => {
    const id = await makeWiki('Sweep')
    const s = await createTextSource(id)
    await saveTextSource(id, s.id, { markdown: '# Swept\n\nBody words here\n', revision: 1 })
    const { rows: [orig] } = await db().query('select content_hash, updated_at from app.source where id = $1', [s.id])
    await db().query('delete from app.source where id = $1', [s.id])
    await sourceStore.sweep([id])
    const { rows: [rebuilt] } = await db().query('select content_hash, updated_at, title, word_count from app.source where id = $1', [s.id])
    expect(rebuilt).toMatchObject({ content_hash: orig.content_hash, title: 'Swept', word_count: 3 })
    expect(rebuilt.updated_at.toISOString().slice(0, 19)).toBe(orig.updated_at.toISOString().slice(0, 19))
  })
})
