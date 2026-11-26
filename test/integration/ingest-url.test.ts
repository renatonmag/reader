// F3 acceptance criteria, driven through `ingestUrl` against a local fixture
// server (allow-listed for tests only), temp WIKI_DATA_DIR and BLOB_DATA_DIR,
// and the local Supabase Postgres. Needs `npm run db:start` and the migrations.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const tmp = mkdtempSync(path.join(os.tmpdir(), 'f3-test-'))
process.env.WIKI_DATA_DIR = path.join(tmp, 'wikis')
process.env.BLOB_DATA_DIR = path.join(tmp, 'blobs')

const { getPool, closePool } = await import('../../server/utils/db')
const { wikiRepo, CommitRuleError, repoPath } = await import('../../server/utils/wiki-repo')
const { wikiStore } = await import('../../server/utils/wikis')
const { blobStore, ensureBlobStoreReadySync } = await import('../../server/utils/blob-store')
const { sourceStore, readManifest } = await import('../../server/utils/sources')
const { isWikiLocked, tryLockWiki } = await import('../../server/utils/wiki-locks')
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
      `<p>Paragraph ${i + 1} about ${topic}. Sources are fetched once, converted to markdown, and committed to the wiki so the agent can cite them by heading. Images are stored outside git by content hash, which keeps the repository small even after hundreds of sources have been added over the years.</p>`,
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
  const w = await wikiStore.create(
    OWNER,
    { name, template: 'blank' },
    () => [
      { path: 'SCHEMA.md', content: '# Schema\n' },
      { path: 'index.md', content: '# Index\n' },
      { path: 'wiki/welcome.md', content: '# Welcome\n' },
      { path: 'raw/.gitkeep', content: '' },
    ],
    'Create wiki from template Blank',
  )
  return w.id
}

const git = (id: string, ...args: string[]) =>
  execFileSync('git', ['--git-dir', repoPath(id), ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } })

const commitCount = (id: string) => Number(git(id, 'rev-list', '--count', 'refs/heads/main').trim())

async function unlocked(id: string) {
  for (let i = 0; i < 200 && isWikiLocked(id); i++) await new Promise((r) => setTimeout(r, 25))
}

async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toMatchObject({ code })
}

beforeAll(async () => {
  ensureBlobStoreReadySync()
  wikiRepo.ensureReadySync()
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
  it('AC1: one commit with the markdown and one manifest line; original and images in the blob store', async () => {
    const before = git(wikiId, 'rev-parse', 'refs/heads/main').trim()
    const src = await ingestUrl(wikiId, { url: `${BASE}/post`, instruction: 'focus on tables' })
    expect(src).toMatchObject({ path: 'raw/a-fixture-post.md', title: 'A Fixture Post', imageCount: 3, siteName: 'Fixture Blog' })

    const head = git(wikiId, 'rev-parse', 'refs/heads/main').trim()
    expect(git(wikiId, 'rev-parse', `${head}^`).trim()).toBe(before)
    const changed = git(wikiId, 'diff', '--name-status', before, head).trim().split('\n').sort()
    expect(changed).toEqual(['A\traw/a-fixture-post.md', 'A\traw/sources.json'])
    const numstat = git(wikiId, 'diff', '--numstat', before, head, '--', 'raw/sources.json').trim()
    expect(numstat.startsWith('3\t0')).toBe(true) // "[", the entry, "]"

    const msg = git(wikiId, 'log', '-1', '--format=%B', head)
    expect(msg).toMatch(/^Add source: A Fixture Post\n\nSource-Id: [a-z0-9]{12}\nKind: url\nPath: raw\/a-fixture-post.md\nUrl: http:\/\/127\.0\.0\.1:4801\/post\nOriginal: [0-9a-f]{64}\.html\nImages: 3 saved, 2 skipped/)
    expect(git(wikiId, 'log', '-1', '--format=%(trailers:key=Source-Id,valueonly)', head).trim()).toBe(src.id)

    const [entry] = await readManifest(wikiId)
    expect(entry!.assets).toHaveLength(3)
    const blobs = (await blobStore.list(wikiId)).map((b) => b.name).sort()
    expect(blobs).toEqual([entry!.hash!, ...entry!.assets].sort())
    expect(blobs.filter((b) => b.endsWith('.png'))).toHaveLength(3)

    const md = (await wikiRepo.readFile(wikiId, 'raw/a-fixture-post.md'))!
    expect(md).toMatch(/^---\nsource_id: "[a-z0-9]{12}"\nkind: "url"\ntitle: "A Fixture Post"\nurl: "http:\/\/127\.0\.0\.1:4801\/post"\n/)
    expect(md).toContain('\n# A Fixture Post\n')
    expect(md).toContain('| A | B |')
    expect(md).toContain('```python\nprint("hi")\n```')
    expect(md.match(/!\[[^\]]*\]\(assets\/[0-9a-f]{64}\.png\)/g)).toHaveLength(3)
    expect(md).toContain('[Logo (not saved)](http://127.0.0.1:4801/img/logo.svg)')
    expect(md).toContain('Images not saved: 2 (too large or unsupported).')
    expect(md.replace(/<https?:[^>\s]+>/g, '')).not.toMatch(/<\/?[a-z][\w-]*[\s>/]/i)
    expect(requests).not.toContain('/secret.png')

    const { rows } = await db().query('select instruction, original, commit_sha from app.source where id = $1', [src.id])
    expect(rows[0]).toMatchObject({ instruction: 'focus on tables', original: entry!.hash, commit_sha: head })
  })

  it('AC5: duplicates are refused, with tracking params too; allowDuplicate adds a snapshot', async () => {
    await expectCode(ingestUrl(wikiId, { url: `${BASE}/post` }), 'duplicate')
    await expectCode(ingestUrl(wikiId, { url: `${BASE}/post?utm_source=x#frag` }), 'duplicate')
    // Through a redirect, caught after the fetch by the final URL.
    await expectCode(ingestUrl(wikiId, { url: `${BASE}/redirect-ok` }), 'duplicate')

    const first = (await readManifest(wikiId))[0]!
    const firstMd = await wikiRepo.readFile(wikiId, first.path)
    const snap = await ingestUrl(wikiId, { url: `${BASE}/post`, allowDuplicate: true })
    expect(snap.path).toBe('raw/a-fixture-post-2.md')
    expect(snap.snapshotOf).toBe(first.id)
    const after = await readManifest(wikiId)
    expect(after[0]).toEqual(first)
    expect(after[1]).toMatchObject({ snapshot_of: first.id })
    expect(await wikiRepo.readFile(wikiId, first.path)).toBe(firstMd)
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
    const commits = commitCount(wikiId)
    const blobs = (await blobStore.list(wikiId)).length
    await expectCode(ingestUrl(wikiId, { url: `${BASE}/js-only` }), 'extraction_empty')
    expect(commitCount(wikiId)).toBe(commits)
    expect((await blobStore.list(wikiId)).length).toBe(blobs)
  })

  it('AC7: a PDF URL points to PDF upload', async () => {
    await expectCode(ingestUrl(wikiId, { url: `${BASE}/doc.pdf` }), 'use_pdf_upload')
  })

  it('AC8: oversized and stalled responses fail without a commit', async () => {
    const commits = commitCount(wikiId)
    await expectCode(ingestUrl(wikiId, { url: `${BASE}/big` }), 'too_large')
    LIMITS.budgetMs = 1500
    const t = Date.now()
    await expectCode(ingestUrl(wikiId, { url: `${BASE}/stall` }), 'timeout')
    expect(Date.now() - t).toBeLessThan(5000)
    expect(commitCount(wikiId)).toBe(commits)
  })

  it('AC9: cancelling mid-fetch commits nothing', async () => {
    const commits = commitCount(wikiId)
    const abort = new AbortController()
    setTimeout(() => abort.abort(), 200)
    await expectCode(ingestUrl(wikiId, { url: `${BASE}/stall` }, { signal: abort.signal }), 'cancelled')
    expect(commitCount(wikiId)).toBe(commits)
  })

  it('AC10: two ingests at once: one wins, the other gets busy', async () => {
    const commits = commitCount(wikiId)
    const results = await Promise.allSettled([
      ingestUrl(wikiId, { url: `${BASE}/slow` }),
      ingestUrl(wikiId, { url: `${BASE}/slow?x=2` }),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: { code: 'busy' } })
    expect(commitCount(wikiId)).toBe(commits + 1)
  })

  it('AC11: commitFiles keeps raw/ immutable and binary-free', async () => {
    const existing = (await readManifest(wikiId))[0]!.path
    await expect(wikiRepo.commitFiles(wikiId, [{ path: existing, content: 'changed' }], 'x')).rejects.toBeInstanceOf(CommitRuleError)
    await expect(wikiRepo.commitFiles(wikiId, [{ path: 'raw/assets/a.png', content: 'x' }], 'x')).rejects.toBeInstanceOf(CommitRuleError)
    await expect(wikiRepo.commitFiles(wikiId, [{ path: 'raw/notes.txt', content: 'x' }], 'x')).rejects.toBeInstanceOf(CommitRuleError)
    await expect(wikiRepo.commitFiles(wikiId, [{ path: 'raw/sources.json', content: '[]\n' }], 'x')).rejects.toBeInstanceOf(CommitRuleError)
    await expect(wikiRepo.commitFiles(wikiId, [{ path: 'index.md', content: 'x' }], 'x')).rejects.toBeInstanceOf(CommitRuleError)
    // The source pipeline's own validator refuses a manifest that drops entries.
    const { assertAppendOnly } = await import('../../server/utils/source-manifest')
    await expect(
      wikiRepo.commitFiles(wikiId, [{ path: 'raw/sources.json', content: '[]\n' }], 'x', { validate: (_p, a, b) => assertAppendOnly(a, b) }),
    ).rejects.toThrow(/only grow/)
  })

  it('AC12 (ingest side): an image that is really HTML is not saved', async () => {
    const src = await ingestUrl(wikiId, { url: `${BASE}/fake-image-post` })
    expect(src.imageCount).toBe(0)
    const md = (await wikiRepo.readFile(wikiId, src.path))!
    expect(md).toContain('[Fake (not saved)](http://127.0.0.1:4801/fake.png)')
  })

  it('AC13: the sweep cleans up after a crash before and after the commit', async () => {
    const commits = commitCount(wikiId)
    await expect(
      ingestUrl(wikiId, { url: `${BASE}/article/crash-1` }, { afterBlobs: () => Promise.reject(new Error('crash')) }),
    ).rejects.toThrow('crash')
    expect(commitCount(wikiId)).toBe(commits)
    const referenced = new Set((await readManifest(wikiId)).flatMap((e) => [e.hash!, ...e.assets]))
    const orphans = (await blobStore.list(wikiId)).filter((b) => !referenced.has(b.name))
    expect(orphans.length).toBeGreaterThan(0)
    expect((await sourceStore.sweep([wikiId])).blobsDeleted).toBe(0) // too young
    expect((await sourceStore.sweep([wikiId], 0)).blobsDeleted).toBe(orphans.length)

    await unlocked(wikiId)
    await expect(
      ingestUrl(wikiId, { url: `${BASE}/article/crash-2` }, { afterCommit: () => Promise.reject(new Error('crash')) }),
    ).rejects.toThrow('crash')
    const entry = (await readManifest(wikiId)).at(-1)!
    expect(await sourceStore.get(wikiId, entry.id)).toBeNull()
    expect((await sourceStore.sweep([wikiId], 0)).rowsRecreated).toBe(1)
    expect(await sourceStore.get(wikiId, entry.id)).toMatchObject({ path: entry.path, title: 'Article crash-2' })
  })

  it('AC14: repos get the reflog settings at create and from ensureSettings', async () => {
    expect(git(wikiId, 'config', 'gc.reflogExpire').trim()).toBe('7.days')
    expect(git(wikiId, 'config', 'gc.reflogExpireUnreachable').trim()).toBe('now')
    git(wikiId, 'config', '--unset', 'gc.reflogExpire')
    await wikiRepo.ensureSettings(wikiId)
    expect(git(wikiId, 'config', 'gc.reflogExpire').trim()).toBe('7.days')
  })

  it('AC2: after 20 sources, git holds only markdown and the pack stays small', async () => {
    const id = await makeWiki('F3 size test')
    let mdBytes = 0
    for (let i = 1; i <= 20; i++) {
      await unlocked(id)
      const s = await ingestUrl(id, { url: `${BASE}/article/${i}` })
      mdBytes += Buffer.byteLength((await wikiRepo.readFile(id, s.path))!)
    }
    await unlocked(id)
    const objects = git(id, 'rev-list', '--objects', '--all').trim().split('\n')
    const rawPaths = new Set(objects.map((l) => l.split(' ')[1]).filter((p): p is string => !!p && p.startsWith('raw/')))
    for (const p of rawPaths) expect(p === 'raw/sources.json' || p === 'raw/.gitkeep' || /^raw\/[a-z0-9-]+\.md$/.test(p)).toBe(true)
    // No binary blobs: none contains a NUL byte.
    const blobs = git(id, 'cat-file', '--batch-all-objects', '--batch-check=%(objecttype) %(objectname)').trim().split('\n')
    for (const l of blobs.filter((x) => x.startsWith('blob '))) {
      const sha = l.split(' ')[1]!
      expect(execFileSync('git', ['--git-dir', repoPath(id), 'cat-file', 'blob', sha]).includes(0)).toBe(false)
    }
    await wikiRepo.gc(id)
    const sizePack = Number(/size-pack: (\d+)/.exec(git(id, 'count-objects', '-v'))![1]) * 1024
    expect(sizePack).toBeLessThan(mdBytes * 2)
    expect((await sourceStore.list(id)).length).toBe(20)
  }, 120_000)

  it('AC15 and delete: delete waits for the lock; purge removes the blob prefix', async () => {
    const id = await makeWiki('F3 purge test')
    await ingestUrl(id, { url: `${BASE}/article/purge` })
    // While an ingest (or its background maintenance) holds the lock, delete refuses.
    await unlocked(id)
    const release = tryLockWiki(id)!
    await expectCode(wikiStore.remove(OWNER, id, 'F3 purge test'), 'run_active')
    release()
    await wikiStore.remove(OWNER, id, 'F3 purge test')
    expect(existsSync(path.join(process.env.BLOB_DATA_DIR!, id))).toBe(true) // trash keeps blobs
    await wikiStore.purge(id)
    expect(existsSync(path.join(process.env.BLOB_DATA_DIR!, id))).toBe(false)
    expect(readdirSync(path.join(process.env.WIKI_DATA_DIR!, '.trash')).some((n) => n.startsWith(id))).toBe(false)
  })
})
