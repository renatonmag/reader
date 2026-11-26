// F3 acceptance criteria, driven through `ingestUrl` against a local fixture
// server (allow-listed for tests only), temp WIKI_DATA_DIR and BLOB_DATA_DIR,
// and the local Supabase Postgres. Needs `npm run db:start` and the migrations.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const tmp = mkdtempSync(path.join(os.tmpdir(), 'f3-test-'))
process.env.WIKI_DATA_DIR = path.join(tmp, 'wikis')
process.env.BLOB_DATA_DIR = path.join(tmp, 'blobs')

const { getPool, closePool } = await import('../../server/utils/db')
const { wikis, wikiAt, ChangeRuleError, prepareSync, sweepWikiData } = await import('../../server/lib/wiki')
const { blobStore, ensureBlobStoreReadySync } = await import('../../server/utils/blob-store')
const { sourceStore, readManifest } = await import('../../server/utils/sources')
const { ingestUrl, LIMITS } = await import('../../server/utils/ingest/url')

const PORT = 4801
const BASE = `http://127.0.0.1:${PORT}`
const OWNER = 'f3testowner0'

// --- fixture server ---------------------------------------------------------

const png = (n: number) =>
  Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`fake png body ${n} `.repeat(20))])

const prose = (topic: string, n = 3) =>
  Array.from(
    { length: n },
    (_, i) =>
      `<p>Paragraph ${i + 1} about ${topic}. Sources are fetched once, converted to markdown, and saved to the wiki so the agent can cite them by heading. Images are stored by content hash, which keeps the wiki small even after hundreds of sources have been added over the years.</p>`,
  ).join('\n')

const post = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
  <meta property="og:site_name" content="Fixture Blog"></head>
  <body><nav><a href="/">Home</a></nav><article><h1>${title}</h1>${body}</article><footer>footer</footer></body></html>`

const requests: string[] = []
const server = http.createServer((req, res) => {
  const url = new URL(req.url!, BASE)
  requests.push(url.pathname)
  const html = (body: string, status = 200) => {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' })
    res.end(body)
  }
  const p = url.pathname
  if (p === '/post') {
    return html(
      post(
        'A Fixture Post',
        `${prose('the main idea')}
        <h2>Section one</h2>${prose('section one')}
        <img src="/img/1.png" alt="One"><img src="/img/2.png" alt="Two"><img src="/img/3.png" alt="Three">
        <img src="/img/logo.svg" alt="Logo"><img src="http://10.0.0.1/secret.png" alt="Internal">
        <h2>Data</h2><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>
        <pre><code class="language-python">print("hi")</code></pre>`,
      ),
    )
  }
  if (p.startsWith('/img/') && p.endsWith('.png')) {
    res.writeHead(200, { 'content-type': 'image/png' })
    return res.end(png(Number(p.match(/\d+/)?.[0] ?? 0)))
  }
  if (p === '/img/logo.svg') {
    res.writeHead(200, { 'content-type': 'image/svg+xml' })
    return res.end('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
  }
  if (p === '/fake.png') {
    res.writeHead(200, { 'content-type': 'image/png' })
    return res.end('<!doctype html><html><body><script>alert(1)</script></body></html>')
  }
  if (p === '/fake-image-post') return html(post('Fake image post', `${prose('fakes', 5)}<img src="/fake.png" alt="Fake">`))
  if (p.startsWith('/article/')) return html(post(`Article ${p.split('/').pop()}`, `${prose(`article ${p}`, 6)}<h2>More</h2>${prose('more', 4)}`))
  if (p === '/js-only') return html('<!doctype html><html><head><title>App</title></head><body><div id="root"></div><script src="/app.js"></script></body></html>')
  if (p === '/doc.pdf') {
    res.writeHead(200, { 'content-type': 'application/pdf' })
    return res.end('%PDF-1.7\n...')
  }
  if (p === '/big') {
    res.writeHead(200, { 'content-type': 'text/html' })
    const chunk = Buffer.alloc(1024 * 1024, 'a')
    let sent = 0
    const pump = () => {
      while (sent < 12 && res.write(chunk)) sent++
      if (sent >= 12) res.end()
      else res.once('drain', () => (sent++, pump()))
    }
    return pump()
  }
  if (p === '/stall') {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.write('<!doctype html><html><body>')
    return // never ends
  }
  if (p === '/slow') {
    return setTimeout(() => html(post('Slow page', prose('slowness', 4))), 400)
  }
  if (p === '/redirect-private') {
    res.writeHead(302, { location: 'http://127.0.0.1:54322/' })
    return res.end()
  }
  if (p === '/redirect-ok') {
    res.writeHead(301, { location: '/post' })
    return res.end()
  }
  res.writeHead(404)
  res.end('not found')
})

// --- helpers ----------------------------------------------------------------

const db = () => getPool()
let wikiId = ''

async function makeWiki(name: string) {
  const w = await wikis.create(OWNER, {
    name,
    template: 'blank',
    templateName: 'Blank',
    files: [
      { path: 'SCHEMA.md', content: '# Schema\n' },
      { path: 'index.md', content: '# Index\n' },
      { path: 'wiki/welcome.md', content: '# Welcome\n' },
      { path: 'raw/sources.json', content: '[]\n' },
    ],
  })
  return w.id
}

const read = (id: string, p: string) => wikiAt(id).read(p)
const wikiPath = (id: string) => path.join(process.env.WIKI_DATA_DIR!, id)
const journalFiles = (id: string) => {
  const dir = path.join(process.env.WIKI_DATA_DIR!, '.journal', id)
  return existsSync(dir) ? readdirSync(dir) : []
}

/** Activity rows of a wiki: one per change (and lifecycle event). */
const changeCount = async (id: string) =>
  Number((await db().query('select count(*) from app.wiki_activity where wiki_id = $1', [id])).rows[0].count)

async function unlocked(id: string) {
  for (let i = 0; i < 200 && (await wikiAt(id).holder()); i++) await new Promise((r) => setTimeout(r, 25))
}

async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toMatchObject({ code })
}

beforeAll(async () => {
  ensureBlobStoreReadySync()
  prepareSync()
  await new Promise<void>((r) => server.listen(PORT, '127.0.0.1', () => r()))
  await db().query(`delete from app."user" where id = $1`, [OWNER])
  await db().query(`insert into app."user" (id, name, email, "emailVerified") values ($1, 'F3 test', 'f3-test@localhost', true)`, [OWNER])
  wikiId = await makeWiki('F3 test wiki')
})

beforeEach(async () => {
  LIMITS.budgetMs = 45_000
  await unlocked(wikiId)
})

afterAll(async () => {
  await db().query(`delete from app."user" where id = $1`, [OWNER]) // cascades to wikis and sources
  await closePool()
  server.closeAllConnections()
  server.close()
  rmSync(tmp, { recursive: true, force: true })
})

// --- tests ------------------------------------------------------------------

describe('F3 ingest from URL', () => {
  it('AC1: one change with the markdown and one manifest line; original and images in the blob store', async () => {
    const before = await changeCount(wikiId)
    const src = await ingestUrl(wikiId, { url: `${BASE}/post`, instruction: 'focus on tables' })
    expect(src).toMatchObject({ path: 'raw/a-fixture-post.md', title: 'A Fixture Post', imageCount: 3, siteName: 'Fixture Blog' })

    expect(await changeCount(wikiId)).toBe(before + 1)
    const [change] = await wikiAt(wikiId).activity({ limit: 1 })
    expect(change).toMatchObject({
      kind: 'source.added',
      actor: 'ingest',
      title: 'Add source: A Fixture Post',
      details: { sourceId: src.id, kind: 'url', path: 'raw/a-fixture-post.md', url: `${BASE}/post`, imagesSaved: 3, imagesSkipped: 2, instruction: 'focus on tables' },
    })
    expect(change!.details.original).toMatch(/^[0-9a-f]{64}\.html$/)
    expect(change!.files).toEqual([
      { path: 'raw/a-fixture-post.md', op: 'add' },
      { path: 'raw/sources.json', op: 'update' },
    ])
    expect(journalFiles(wikiId)).toEqual([])
    expect(await read(wikiId, 'raw/sources.json')).toMatch(/^\[\n\{"id":"[a-z0-9]{12}",[^\n]+\}\n\]\n$/) // "[", the entry, "]"

    const [entry] = await readManifest(wikiId)
    expect(entry!.assets).toHaveLength(3)
    const blobs = (await blobStore.list(wikiId)).map((b) => b.name).sort()
    expect(blobs).toEqual([entry!.hash!, ...entry!.assets].sort())
    expect(blobs.filter((b) => b.endsWith('.png'))).toHaveLength(3)

    const md = (await read(wikiId, 'raw/a-fixture-post.md'))!
    expect(md).toMatch(/^---\nsource_id: "[a-z0-9]{12}"\nkind: "url"\ntitle: "A Fixture Post"\nurl: "http:\/\/127\.0\.0\.1:4801\/post"\n/)
    expect(md).toContain('\n# A Fixture Post\n')
    expect(md).toContain('| A | B |')
    expect(md).toContain('```python\nprint("hi")\n```')
    expect(md.match(/!\[[^\]]*\]\(assets\/[0-9a-f]{64}\.png\)/g)).toHaveLength(3)
    expect(md).toContain('[Logo (not saved)](http://127.0.0.1:4801/img/logo.svg)')
    expect(md).toContain('Images not saved: 2 (too large or unsupported).')
    expect(md.replace(/<https?:[^>\s]+>/g, '')).not.toMatch(/<\/?[a-z][\w-]*[\s>/]/i)
    expect(requests).not.toContain('/secret.png')

    const { rows } = await db().query('select instruction, original, change_id from app.source where id = $1', [src.id])
    expect(rows[0]).toMatchObject({ instruction: 'focus on tables', original: entry!.hash, change_id: change!.id })
  })

  it('AC5: duplicates are refused, with tracking params too; allowDuplicate adds a snapshot', async () => {
    await expectCode(ingestUrl(wikiId, { url: `${BASE}/post` }), 'duplicate')
    await expectCode(ingestUrl(wikiId, { url: `${BASE}/post?utm_source=x#frag` }), 'duplicate')
    // Through a redirect, caught after the fetch by the final URL.
    await expectCode(ingestUrl(wikiId, { url: `${BASE}/redirect-ok` }), 'duplicate')

    const first = (await readManifest(wikiId))[0]!
    const firstMd = await read(wikiId, first.path)
    const snap = await ingestUrl(wikiId, { url: `${BASE}/post`, allowDuplicate: true })
    expect(snap.path).toBe('raw/a-fixture-post-2.md')
    expect(snap.snapshotOf).toBe(first.id)
    const after = await readManifest(wikiId)
    expect(after[0]).toEqual(first)
    expect(after[1]).toMatchObject({ snapshot_of: first.id })
    expect(await read(wikiId, first.path)).toBe(firstMd)
  })

  it('AC4: private addresses are blocked, also through redirects', async () => {
    for (const url of [
      'http://127.0.0.1:54322/',
      'http://localhost/',
      'http://[::1]/',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.1/',
      'http://2130706433/',
      `${BASE}/redirect-private`,
    ]) {
      await expectCode(ingestUrl(wikiId, { url }), 'blocked_address')
    }
  })

  it('AC6: a JS-only page is refused and leaves nothing behind', async () => {
    const changes = await changeCount(wikiId)
    const blobs = (await blobStore.list(wikiId)).length
    await expectCode(ingestUrl(wikiId, { url: `${BASE}/js-only` }), 'extraction_empty')
    expect(await changeCount(wikiId)).toBe(changes)
    expect((await blobStore.list(wikiId)).length).toBe(blobs)
  })

  it('AC7: a PDF URL points to PDF upload', async () => {
    await expectCode(ingestUrl(wikiId, { url: `${BASE}/doc.pdf` }), 'use_pdf_upload')
  })

  it('AC8: oversized and stalled responses fail without a change', async () => {
    const changes = await changeCount(wikiId)
    await expectCode(ingestUrl(wikiId, { url: `${BASE}/big` }), 'too_large')
    LIMITS.budgetMs = 1500
    const t = Date.now()
    await expectCode(ingestUrl(wikiId, { url: `${BASE}/stall` }), 'timeout')
    expect(Date.now() - t).toBeLessThan(5000)
    expect(await changeCount(wikiId)).toBe(changes)
  })

  it('AC9: cancelling mid-fetch changes nothing', async () => {
    const changes = await changeCount(wikiId)
    const abort = new AbortController()
    setTimeout(() => abort.abort(), 200)
    await expectCode(ingestUrl(wikiId, { url: `${BASE}/stall` }, { signal: abort.signal }), 'cancelled')
    expect(await changeCount(wikiId)).toBe(changes)
  })

  it('AC10: two ingests at once: one wins, the other gets busy', async () => {
    const changes = await changeCount(wikiId)
    const results = await Promise.allSettled([
      ingestUrl(wikiId, { url: `${BASE}/slow` }),
      ingestUrl(wikiId, { url: `${BASE}/slow?x=2` }),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: { code: 'busy' } })
    expect(await changeCount(wikiId)).toBe(changes + 1)
  })

  it('AC11: the rules keep raw/ immutable, append-only and markdown-only', async () => {
    const wiki = wikiAt(wikiId)
    const existing = (await readManifest(wikiId))[0]!.path
    const lease = await wiki.lock({ kind: 'edit' })
    const ingest = (put: { path: string; content: string }[]) => wiki.change(lease, { kind: 'source.added', actor: 'ingest', title: 'x', put })
    try {
      await expect(ingest([{ path: existing, content: 'changed' }])).rejects.toThrow(/immutable/)
      await expect(ingest([{ path: 'raw/assets/a.png', content: 'x' }])).rejects.toBeInstanceOf(ChangeRuleError)
      await expect(ingest([{ path: 'raw/notes.txt', content: 'x' }])).rejects.toBeInstanceOf(ChangeRuleError)
      await expect(ingest([{ path: 'raw/sources.json', content: '[]\n' }])).rejects.toThrow(/only grow/)
      await expect(ingest([{ path: 'index.md', content: 'x' }])).rejects.toBeInstanceOf(ChangeRuleError)
      await expect(ingest([{ path: 'raw/new.md', content: 'a\u0000b' }])).rejects.toThrow(/not text/)
      for (const bad of ['../x.md', 'raw/../index.md', '.git/config', 'raw/.hidden.md', 'wiki\\x.md', '/etc/passwd']) {
        await expect(ingest([{ path: bad, content: 'x' }])).rejects.toBeInstanceOf(ChangeRuleError)
      }
      // A refused change writes nothing.
      expect(journalFiles(wikiId)).toEqual([])
    } finally {
      await lease.release()
    }
  })

  it('AC12 (ingest side): an image that is really HTML is not saved', async () => {
    const src = await ingestUrl(wikiId, { url: `${BASE}/fake-image-post` })
    expect(src.imageCount).toBe(0)
    const md = (await read(wikiId, src.path))!
    expect(md).toContain('[Fake (not saved)](http://127.0.0.1:4801/fake.png)')
  })

  it('AC13: the sweeps clean up after a crash before, during and after the change', async () => {
    const changes = await changeCount(wikiId)
    await expect(
      ingestUrl(wikiId, { url: `${BASE}/article/crash-1` }, { afterBlobs: () => Promise.reject(new Error('crash')) }),
    ).rejects.toThrow('crash')
    expect(await changeCount(wikiId)).toBe(changes)
    const referenced = new Set((await readManifest(wikiId)).flatMap((e) => [e.hash!, ...e.assets]))
    const orphans = (await blobStore.list(wikiId)).filter((b) => !referenced.has(b.name))
    expect(orphans.length).toBeGreaterThan(0)
    expect((await sourceStore.sweep([wikiId])).blobsDeleted).toBe(0) // too young
    expect((await sourceStore.sweep([wikiId], 0)).blobsDeleted).toBe(orphans.length)

    // Crash after the files are written, before the change is recorded:
    // the files are there, the row and the activity entry are not.
    await unlocked(wikiId)
    const manifestBefore = (await readManifest(wikiId)).length
    await expect(
      ingestUrl(wikiId, { url: `${BASE}/article/crash-2` }, { afterApply: () => Promise.reject(new Error('crash')) }),
    ).rejects.toThrow('crash')
    const entry = (await readManifest(wikiId)).at(-1)!
    expect((await readManifest(wikiId)).length).toBe(manifestBefore + 1)
    expect(await sourceStore.get(wikiId, entry.id)).toBeNull()
    expect(await changeCount(wikiId)).toBe(changes)
    expect(journalFiles(wikiId)).toHaveLength(1)
    // "Restart": the boot sweep records the change, the source sweep re-creates the row with its change.
    const prepared = prepareSync()
    expect((await sweepWikiData(prepared)).recorded).toBe(1)
    expect(journalFiles(wikiId)).toEqual([])
    expect(await changeCount(wikiId)).toBe(changes + 1)
    expect((await sourceStore.sweep([wikiId], 0)).rowsRecreated).toBe(1)
    const [change] = await wikiAt(wikiId).activity({ limit: 1 })
    expect(change!.details.sourceId).toBe(entry.id)
    const { rows } = await db().query('select change_id from app.source where id = $1', [entry.id])
    expect(rows[0].change_id).toBe(change!.id)
    expect(await sourceStore.get(wikiId, entry.id)).toMatchObject({ path: entry.path, title: 'Article crash-2' })

    // Crash after the journal, before any file is written: replay writes them.
    await unlocked(wikiId)
    await expect(
      ingestUrl(wikiId, { url: `${BASE}/article/crash-3` }, {
        afterJournal: () => {
          throw new Error('crash')
        },
      }),
    ).rejects.toThrow('crash')
    expect((await readManifest(wikiId)).length).toBe(manifestBefore + 1)
    expect(existsSync(path.join(wikiPath(wikiId), 'raw/article-crash-3.md'))).toBe(false)
    const again = prepareSync()
    expect(again.replayed).toHaveLength(1)
    expect((await read(wikiId, 'raw/article-crash-3.md'))!).toContain('# Article crash-3')
    expect((await readManifest(wikiId)).length).toBe(manifestBefore + 2)
    // Replaying twice is harmless.
    expect(prepareSync().replayed).toHaveLength(1)
    await sweepWikiData(again)
    expect(journalFiles(wikiId)).toEqual([])
    expect(await changeCount(wikiId)).toBe(changes + 2)
  })

  it('a wiki is a plain directory: no git, nothing hidden, the template files plus sources', async () => {
    const files = await wikiAt(wikiId).tree()
    expect(files).toEqual(expect.arrayContaining(['SCHEMA.md', 'index.md', 'raw/sources.json', 'wiki/welcome.md']))
    expect(readdirSync(wikiPath(wikiId)).filter((n) => n.startsWith('.'))).toEqual([])
    for (const f of files) expect(f === 'raw/sources.json' || f.endsWith('.md')).toBe(true)
    const [created] = (await wikiAt(wikiId).activity({ limit: 200 })).filter((a) => a.kind === 'wiki.created')
    expect(created).toMatchObject({ title: 'Create wiki from template Blank', files: expect.arrayContaining([{ path: 'SCHEMA.md', op: 'add' }]) })
  })

  it('AC2: after 20 sources, the wiki holds only markdown and the manifest', async () => {
    const id = await makeWiki('F3 size test')
    for (let i = 1; i <= 20; i++) {
      await unlocked(id)
      await ingestUrl(id, { url: `${BASE}/article/${i}` })
    }
    const raw = (await wikiAt(id).tree()).filter((p) => p.startsWith('raw/'))
    expect(raw).toHaveLength(21)
    for (const p of raw) {
      expect(p === 'raw/sources.json' || /^raw\/[a-z0-9-]+\.md$/.test(p)).toBe(true)
      expect(readFileSync(path.join(wikiPath(id), p)).includes(0)).toBe(false)
    }
    expect((await sourceStore.list(id)).length).toBe(20)
    expect(await changeCount(id)).toBe(21) // created + 20 sources
  }, 120_000)

  it('AC15 and delete: delete waits for the lease; purge removes the blob prefix', async () => {
    const id = await makeWiki('F3 purge test')
    await ingestUrl(id, { url: `${BASE}/article/purge` })
    // While an ingest holds the lease, delete is busy; while a run does, run_active.
    await unlocked(id)
    const ingestLease = await wikiAt(id).lock({ kind: 'ingest' })
    await expectCode(wikis.remove(OWNER, id, 'F3 purge test'), 'busy')
    await expectCode(ingestUrl(id, { url: `${BASE}/article/purge-2` }), 'busy')
    await ingestLease.release()
    const runLease = await wikiAt(id).lock({ kind: 'run' })
    await expect(wikis.remove(OWNER, id, 'F3 purge test')).rejects.toMatchObject({ code: 'run_active', extra: { holder: 'run' } })
    await expectCode(ingestUrl(id, { url: `${BASE}/article/purge-2` }), 'run_active')
    // Rename only touches the row: allowed during a run.
    await wikis.rename(OWNER, id, 'F3 purge test renamed')
    await wikis.rename(OWNER, id, 'F3 purge test')
    await runLease.release()
    await wikis.remove(OWNER, id, 'F3 purge test')
    expect(existsSync(path.join(process.env.BLOB_DATA_DIR!, id))).toBe(true) // trash keeps blobs
    await wikis.purge(id)
    expect(existsSync(path.join(process.env.BLOB_DATA_DIR!, id))).toBe(false)
    expect(readdirSync(path.join(process.env.WIKI_DATA_DIR!, '.trash')).some((n) => n.startsWith(id))).toBe(false)
  })
})
