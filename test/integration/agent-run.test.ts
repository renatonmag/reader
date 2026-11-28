// F6 acceptance criteria with the fake runner: the queue, the worker (inline,
// in this process), the copy, diff and filter, the stage, page checks,
// events, cancel, retry, the crash sweep and the draft preview, against a
// temp WIKI_DATA_DIR and AGENT_RUN_DIR and the local Supabase Postgres.
// Needs `npm run db:start` and the migrations.
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const tmp = mkdtempSync(path.join(os.tmpdir(), 'f6-test-'))
process.env.WIKI_DATA_DIR = path.join(tmp, 'wikis')
process.env.BLOB_DATA_DIR = path.join(tmp, 'blobs')
process.env.AGENT_RUN_DIR = path.join(tmp, 'runs')
process.env.AGENT_RUNTIME = 'fake'

const { getPool, closePool } = await import('../../server/utils/db')
const { wikis, wikiAt, prepareSync } = await import('../../server/lib/wiki')
const { ensureBlobStoreReadySync } = await import('../../server/utils/blob-store')
const { sourceStore } = await import('../../server/utils/sources')
const { ingestUrl } = await import('../../server/utils/ingest/url')
const { createTextSource, saveTextSource } = await import('../../server/utils/ingest/text')
const agent = await import('../../server/lib/agent')
const { FakeRunner } = await import('../../server/lib/agent/fake-runner')
const { getRun, listEvents } = await import('../../server/lib/agent/store')
const { runPaths } = await import('../../server/lib/agent/workspace')

const OWNER = 'f6testowner0'
const PORT = 4801
const BASE = `http://127.0.0.1:${PORT}`
const db = () => getPool()

const SCHEMA = `# Schema

## Page types

| Type | Use for |
| --- | --- |
| \`summary\` | A source in brief |
| \`concept\` | An idea |

## Page format

Front matter, title, summary, sources.
`

const para = (topic: string) =>
  Array.from(
    { length: 3 },
    (_, i) =>
      `<p>Paragraph ${i + 1} on ${topic}. Attention lets a model weigh every part of its input when it builds each output, and it replaced recurrence in many sequence models. It is now the core of most language models, which is why a wiki about the field needs a clear page on it.</p>`,
  ).join('\n')

const article = (title: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head>
<body><article><h1>${title}</h1>
${para('the idea')}
<h2>Scaled dot-product attention</h2>${para('scaled dot-product attention')}
<h2>Multi-head attention</h2>${para('multi-head attention')}
</article></body></html>`

const server = http.createServer((req, res) => {
  const name = new URL(req.url!, BASE).pathname.slice(1) || 'post'
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.end(article(`Attention ${name}`))
})

// The fake runner's script and pace, per test.
let script = ''
let delayMs = 0
const ourWikis: string[] = []
let worker: ReturnType<typeof agent.startWorker>

async function makeWiki(name: string, extra: { path: string; content: string }[] = []) {
  const w = await wikis.create(OWNER, {
    name,
    template: 'blank',
    templateName: 'Blank',
    files: [
      { path: 'SCHEMA.md', content: SCHEMA },
      { path: 'index.md', content: '# Index\n' },
      { path: 'raw/sources.json', content: '[]\n' },
      { path: 'wiki/welcome.md', content: '---\ntype: guide\n---\n# Welcome\n\nAbout scaled dot-product attention, later.\n' },
      ...extra,
    ],
  })
  ourWikis.push(w.id)
  return w.id
}

const treeHash = (wikiId: string) => {
  const root = path.join(process.env.WIKI_DATA_DIR!, wikiId)
  const h = createHash('sha256')
  const walk = (dir: string, rel: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const r = `${rel}/${e.name}`
      if (e.isDirectory()) walk(path.join(dir, e.name), r)
      else h.update(r).update(readFileSync(path.join(dir, e.name)))
    }
  }
  walk(root, '')
  return h.digest('hex')
}

async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, ms = 10_000): Promise<T> {
  const until = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > until) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 25))
  }
}

/** Waits for the run's final status and its `run.ended` event (written just after the status). */
const waitEnd = (runId: string, ms?: number) =>
  waitFor(async () => {
    const r = await getRun(runId)
    if (!r || !['applied', 'discarded', 'failed', 'cancelled'].includes(r.status)) return null
    return (await listEvents(runId)).some((e) => e.type === 'run.ended') ? r : null
  }, ms)

async function addUrl(wikiId: string, name: string, opts: { run?: boolean } = {}) {
  return ingestUrl(wikiId, { url: `${BASE}/${name}` }, { run: opts.run })
}

beforeAll(async () => {
  prepareSync()
  ensureBlobStoreReadySync()
  await new Promise<void>((r) => server.listen(PORT, '127.0.0.1', r))
  await db().query(`delete from app."user" where id = $1`, [OWNER])
  await db().query(`insert into app."user" (id, name, email, "emailVerified") values ($1, 'F6 test', 'f6-test@localhost', true)`, [OWNER])
  worker = agent.startWorker({ mode: 'inline', runnerFactory: () => new FakeRunner(script, delayMs), pollMs: 50, onlyWikis: () => ourWikis })
})

afterAll(async () => {
  await worker.stop()
  await agent.closeListener()
  await db().query(`delete from app."user" where id = $1`, [OWNER])
  await closePool()
  await new Promise((r) => server.close(r))
  rmSync(tmp, { recursive: true, force: true })
})

describe('an ingest run', () => {
  it('auto-enqueues with a URL source, writes pages, fixes nothing it needn’t, and applies one change', async () => {
    script = ''
    const id = await makeWiki('Happy path')
    const source = await addUrl(id, 'post')
    expect(source.ingest).toMatchObject({ status: 'queued', runId: expect.any(String) })
    const run = await waitEnd(source.ingest!.runId!)
    expect(run.status).toBe('applied')

    const live = wikiAt(id)
    const slug = source.path.slice(4, -3)
    const page = await live.read(`wiki/${slug}-summary.md`)
    expect(page).toMatch(/^---\ntype: summary\nsources: \[raw\//)
    expect(page).toContain(`(../${source.path}#scaled-dot-product-attention)`)
    expect(await live.read('index.md')).toContain(`[[${slug}-summary|`)
    // The grep found the welcome page, so it gained a See also link.
    expect(await live.read('wiki/welcome.md')).toContain(`See also: [[${slug}-summary`)

    const applied = (await live.activity()).find((a) => a.kind === 'run.applied')!
    expect(applied.title).toBe(`Add summary of ${source.title}`)
    expect(applied.files.map((f) => f.path).sort()).toEqual(['index.md', `wiki/${slug}-summary.md`, 'wiki/welcome.md'])
    expect(applied.details).toMatchObject({ runId: run.id, sourceId: source.id, sourceHash: run.source_hash, toolCalls: 5, tokens: expect.any(Object) })
    expect(run.change_id).toBe(applied.id)
    const row = await sourceStore.row(id, source.id)
    expect(row!.content_hash).toMatch(/^[0-9a-f]{64}$/)
    expect((row as unknown as { ingested_hash: string }).ingested_hash).toBe(row!.content_hash)
    expect((await sourceStore.get(id, source.id))!.ingest).toMatchObject({ status: 'ingested', runId: run.id })

    // Events: in order, the plan first, a row per page, run.ended last.
    const events = await listEvents(run.id)
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1))
    expect(events[0]).toMatchObject({ type: 'run.status', data: { status: 'queued' } })
    expect(events.find((e) => e.type === 'text')!.data).toMatchObject({ text: expect.stringContaining('Plan:') })
    expect(events.filter((e) => e.type === 'page.written').map((e) => e.data)).toContainEqual({ path: `wiki/${slug}-summary.md`, op: 'add' })
    expect(events.at(-1)).toMatchObject({ type: 'run.ended', data: { status: 'applied', activityId: applied.id } })
    // Cleaned up: the run directory and the stage are gone, and so is the lease.
    expect(existsSync(runPaths(run.id).dir)).toBe(false)
    expect(await live.holder()).toBeNull()
  })

  it('holds the lease while it runs (409 run_active), then lets go', async () => {
    script = ''
    delayMs = 150
    const id = await makeWiki('Busy')
    const source = await addUrl(id, 'busy')
    await waitFor(async () => (await getRun(source.ingest!.runId!))?.status === 'running')
    await waitFor(async () => (await wikiAt(id).holder()) === 'run')
    await expect(createTextSource(id)).rejects.toMatchObject({ code: 'run_active' })
    await expect(addUrl(id, 'other')).rejects.toMatchObject({ code: 'run_active' })
    expect(await wikiAt(id).read('index.md')).toBe('# Index\n')
    delayMs = 0
    expect((await waitEnd(source.ingest!.runId!)).status).toBe('applied')
  })

  it('adds a source without a run when asked', async () => {
    const id = await makeWiki('No run')
    const source = await addUrl(id, 'norun', { run: false })
    expect(source.ingest).toEqual({ status: 'none' })
    expect((await db().query('select count(*) from app.agent_run where source_id = $1', [source.id])).rows[0].count).toBe('0')
  })
})

describe('stopping and failing', () => {
  it('Stop: cancelled within 5 s, nothing changed, run directory gone, run.discarded logged', async () => {
    script = ''
    delayMs = 300
    const id = await makeWiki('Cancel')
    const source = await addUrl(id, 'cancel')
    const runId = source.ingest!.runId!
    await waitFor(async () => (await listEvents(runId)).some((e) => e.type === 'tool.call'))
    const before = treeHash(id)
    const t0 = Date.now()
    expect(await agent.cancelRun(id, runId)).toBe('requested')
    const run = await waitEnd(runId, 5000)
    expect(Date.now() - t0).toBeLessThan(5000)
    expect(run.status).toBe('cancelled')
    expect(treeHash(id)).toBe(before)
    expect(existsSync(runPaths(runId).dir)).toBe(false)
    const discarded = (await wikiAt(id).activity()).find((a) => a.kind === 'run.discarded')!
    expect(discarded.title).toMatch(/^Run cancelled/)
    expect(await wikiAt(id).holder()).toBeNull()
    delayMs = 0
  })

  it('cancels a queued run at once', async () => {
    const id = await makeWiki('Cancel queued')
    const source = await addUrl(id, 'q', { run: false })
    // Hold the single running slot with a slow run elsewhere so this one stays queued.
    const other = await makeWiki('Cancel queued, other')
    delayMs = 200
    const blocker = await addUrl(other, 'blocker')
    // Running and holding its wiki's lease (another worker on this database may claim and release it first).
    await waitFor(async () => (await wikiAt(other).holder()) === 'run')
    const queued = await agent.enqueueIngest(id, { sourceId: source.id })
    expect(queued).toMatchObject({ status: 'queued', position: 1 })
    expect(await agent.cancelRun(id, queued.id)).toBe('cancelled')
    expect((await getRun(queued.id))!.status).toBe('cancelled')
    expect((await listEvents(queued.id)).at(-1)).toMatchObject({ type: 'run.ended', data: { status: 'cancelled' } })
    delayMs = 0
    await waitEnd(blocker.ingest!.runId!)
  })

  it('fail-at:3 fails with a reason, the wiki unchanged; Retry succeeds with retry_of', async () => {
    script = 'fail-at:3'
    const id = await makeWiki('Fail')
    const before = treeHash(id)
    const source = await addUrl(id, 'fail')
    const afterAdd = treeHash(id)
    expect(afterAdd).not.toBe(before)
    const run = await waitEnd(source.ingest!.runId!)
    expect(run.status).toBe('failed')
    expect(run.reason).toMatch(/Simulated failure at tool call 3/)
    expect(treeHash(id)).toBe(afterAdd)
    expect((await sourceStore.get(id, source.id))!.ingest!.status).toBe('failed')
    script = ''
    const retry = await agent.enqueueIngest(id, { sourceId: source.id, retryOf: run.id })
    expect(retry.retryOf).toBe(run.id)
    expect((await waitEnd(retry.id)).status).toBe('applied')
  })

  it('loop: stops at 40 tool calls and applies nothing', async () => {
    script = 'loop'
    const id = await makeWiki('Loop')
    const source = await addUrl(id, 'loop')
    const before = treeHash(id)
    const run = await waitEnd(source.ingest!.runId!, 20_000)
    expect(run.status).toBe('failed')
    expect(run.reason).toBe('The run hit its limit of 40 tool calls before finishing.')
    expect(run.tool_calls).toBe(40)
    expect(treeHash(id)).toBe(before)
  })

  it('usage-limit and max-turns say why', async () => {
    const id = await makeWiki('Limits')
    script = 'usage-limit'
    const a = await waitEnd((await addUrl(id, 'usage')).ingest!.runId!)
    expect(a.reason).toBe('Claude usage limit reached; try again after 5pm (UTC).')
    script = 'max-turns'
    const b = await waitEnd((await addUrl(id, 'turns')).ingest!.runId!)
    expect(b.reason).toBe('The run hit its limit of 30 turns before finishing.')
  })
})

describe('the filter and the checks', () => {
  it('touch-raw: pages applied, raw/ and SCHEMA.md byte-identical, the run says what it ignored', async () => {
    script = 'touch-raw'
    const id = await makeWiki('Touch raw')
    const source = await addUrl(id, 'raw')
    const rawBefore = await wikiAt(id).read(source.path)
    const run = await waitEnd(source.ingest!.runId!)
    expect(run.status).toBe('applied')
    expect(await wikiAt(id).read(source.path)).toBe(rawBefore)
    expect(await wikiAt(id).read('SCHEMA.md')).toBe(SCHEMA)
    const notes = (await listEvents(run.id)).filter((e) => e.type === 'run.note').map((e) => (e.data as { text: string }).text)
    expect(notes).toContainEqual(`Ignored changes to ${source.path}, SCHEMA.md`)
  })

  it('bad-page: applied with the no-Sources warning; no-index: the worker adds the page', async () => {
    script = 'bad-page'
    const id = await makeWiki('Bad page')
    const s1 = await addUrl(id, 'bad')
    const r1 = await waitEnd(s1.ingest!.runId!)
    expect(r1.status).toBe('applied')
    const page = `wiki/${s1.path.slice(4, -3)}-summary.md`
    expect(r1.warnings).toContainEqual({ path: page, text: `${page}: no Sources section` })
    const applied = (await wikiAt(id).activity()).find((a) => a.kind === 'run.applied')!
    expect(applied.details.warnings).toContainEqual({ path: page, text: `${page}: no Sources section` })

    script = 'no-index'
    const s2 = await addUrl(id, 'noindex')
    const r2 = await waitEnd(s2.ingest!.runId!)
    const slug2 = s2.path.slice(4, -3)
    expect(await wikiAt(id).read('index.md')).toContain(`[[${slug2}-summary|Summary: ${s2.title}]]`)
    const notes = (await listEvents(r2.id)).filter((e) => e.type === 'run.note').map((e) => (e.data as { text: string }).text)
    expect(notes).toContainEqual(`Fixed index.md: added wiki/${slug2}-summary.md`)
  })

  it('no-summary falls back to the source title', async () => {
    script = 'no-summary'
    const id = await makeWiki('No summary')
    const s = await addUrl(id, 'nosum')
    const r = await waitEnd(s.ingest!.runId!)
    expect(r.summary).toBe(`Ingest: ${s.title}`)
  })
})

describe('enqueue refusals', () => {
  it('too_long, empty_source and run_queued', async () => {
    script = ''
    const id = await makeWiki('Refusals')
    const text = await createTextSource(id)
    await expect(agent.enqueueIngest(id, { sourceId: text.id })).rejects.toMatchObject({ code: 'empty_source', status: 422 })

    process.env.AGENT_MAX_SOURCE_WORDS = '10'
    try {
      const long = await addUrl(id, 'long')
      expect(long.ingest).toEqual({ status: 'none' })
      await expect(agent.enqueueIngest(id, { sourceId: long.id })).rejects.toMatchObject({ code: 'too_long', status: 422 })
    } finally {
      delete process.env.AGENT_MAX_SOURCE_WORDS
    }

    delayMs = 200
    const s = await addUrl(id, 'twice')
    await expect(agent.enqueueIngest(id, { sourceId: s.id })).rejects.toMatchObject({ code: 'run_queued', status: 409 })
    delayMs = 0
    await waitEnd(s.ingest!.runId!)
  })

  it('a text source: Send to agent records the hash on screen; editing after shows changed', async () => {
    script = ''
    const id = await makeWiki('Text')
    const t = await createTextSource(id)
    const saved = await saveTextSource(id, t.id, { markdown: '# Notes on attention\n\nAttention weighs inputs.\n\n## Heads\n\nSeveral heads run in parallel.\n', revision: 1 })
    const run = await agent.enqueueIngest(id, { sourceId: t.id })
    const row = await sourceStore.row(id, t.id)
    expect(run.sourceHash).toBe(row!.content_hash)
    expect((await waitEnd(run.id)).status).toBe('applied')
    expect((await sourceStore.get(id, t.id))!.ingest!.status).toBe('ingested')
    await saveTextSource(id, t.id, { markdown: '# Notes on attention\n\nAttention weighs inputs. More.\n', revision: saved.revision })
    expect((await sourceStore.get(id, t.id))!.ingest!.status).toBe('changed')
  })
})

describe('draft preview (F6.19)', () => {
  it('serves pages the run wrote, refuses everything else, and stops when the run ends', async () => {
    script = ''
    delayMs = 250
    const id = await makeWiki('Draft')
    const source = await addUrl(id, 'draft')
    const runId = source.ingest!.runId!
    const page = `wiki/${source.path.slice(4, -3)}-summary.md`
    await waitFor(async () => (await listEvents(runId)).some((e) => e.type === 'page.written' && (e.data as { path: string }).path === page))
    const d = await agent.draftPage(id, runId, page)
    expect(d).toMatchObject({ path: page, op: 'add' })
    expect(d.markdown).toContain('# Summary:')

    const refused = async (p: string) => expect(agent.draftPage(id, runId, p)).rejects.toMatchObject({ status: 404 })
    await refused(source.path)
    await refused('SCHEMA.md')
    await refused('../.env')
    await refused('wiki/welcome.md') // not touched (yet)
    symlinkSync('/etc/passwd', path.join(runPaths(runId).wiki, 'wiki', 'leak.md'))
    await refused('wiki/leak.md')

    delayMs = 0
    const run = await waitEnd(runId)
    expect(run.status).toBe('applied')
    await refused(page)
    // The symlink was dropped by the filter, never applied.
    expect(await wikiAt(id).read('wiki/leak.md')).toBeNull()
  })
})

describe('crash sweep', () => {
  it('a running run without a lease becomes failed, with run.discarded and its directory removed', async () => {
    const id = await makeWiki('Crash')
    const source = await addUrl(id, 'crash', { run: false })
    const runId = 'crashrun0001'
    await db().query(
      `insert into app.agent_run (id, wiki_id, operation, source_id, status, started_at) values ($1, $2, 'ingest', $3, 'queued', now())`,
      [runId, id, source.id],
    )
    // Mark it running only once nothing else runs (concurrency 1), as a crashed worker would leave it.
    await waitFor(async () => (await db().query(`update app.agent_run set status = 'running' where id = $1 and not exists (select 1 from app.agent_run where status = 'running') returning 1`, [runId])).rowCount)
    const before = treeHash(id)
    await agent.sweepRuns()
    const r = (await getRun(runId))!
    expect(r.status).toBe('failed')
    expect(r.reason).toBe('The worker stopped during this run.')
    expect((await wikiAt(id).activity()).find((a) => a.kind === 'run.discarded')!.title).toMatch(/^Run failed/)
    expect(treeHash(id)).toBe(before)
  })
})
