// The wiki library's pure parts: path validation and who may change what.
import { describe, expect, it } from 'vitest'
import { ChangeRuleError } from '../../server/lib/wiki/errors'
import { pathSegments, resolveIn } from '../../server/lib/wiki/layout'
import { areaOf, checkChange, MAX_FILES_PER_CHANGE, type ChangeActor, type PlannedOp } from '../../server/lib/wiki/rules'

const manifest = (n: number) =>
  `[\n${Array.from({ length: n }, (_, i) => JSON.stringify({ id: `aaaaaaaaaa${String(i).padStart(2, '0')}`, kind: 'text', path: `raw/s${i}.md`, title: 't', assets: [], added: '2026-11-26' })).join(',\n')}\n]\n`

const put = (path: string, before: string | null = null, content = 'x'): PlannedOp => ({ path, op: 'put', content, before })
const del = (path: string, before: string | null = 'x'): PlannedOp => ({ path, op: 'delete', before })
const ok = (actor: ChangeActor, ...ops: PlannedOp[]) => expect(() => checkChange(actor, ops)).not.toThrow()
const no = (actor: ChangeActor, ...ops: PlannedOp[]) => expect(() => checkChange(actor, ops)).toThrow(ChangeRuleError)

describe('paths', () => {
  it('accepts plain relative paths', () => {
    expect(pathSegments('wiki/a/b.md')).toEqual(['wiki', 'a', 'b.md'])
    expect(resolveIn('/data/w', 'raw/x.md')).toBe('/data/w/raw/x.md')
  })

  it.each(['', '/etc/passwd', '../x', 'a/../b', 'a//b', './a', '.git/config', 'raw/.hidden', 'a\\b', 'a\u0000b', 'a\nb', 'x'.repeat(501)])(
    'refuses %j',
    (p) => {
      expect(pathSegments(p)).toBeNull()
      expect(resolveIn('/data/w', p)).toBeNull()
    },
  )
})

describe('areas', () => {
  it.each([
    ['raw/sources.json', 'manifest'],
    ['raw/a-b.md', 'source'],
    ['index.md', 'index'],
    ['SCHEMA.md', 'schema'],
    ['wiki/a.md', 'page'],
    ['wiki/topics/a-b.md', 'page'],
    ['raw/a/b.md', null],
    ['raw/A.md', null],
    ['raw/x.txt', null],
    ['wiki/Topics/a.md', null],
    ['wiki/a.png', null],
    ['log.md', null],
    ['wiki', null],
  ])('%s → %s', (p, area) => expect(areaOf(p)).toBe(area))
})

describe('rules by actor', () => {
  it('ingest adds sources and grows the manifest, nothing else', () => {
    ok('ingest', put('raw/new.md'), put('raw/sources.json', manifest(1), manifest(2)))
    ok('ingest', put('raw/sources.json', null, manifest(1)))
    no('ingest', put('raw/old.md', 'old'))
    no('ingest', del('raw/old.md'))
    no('ingest', put('raw/sources.json', manifest(2), manifest(1)))
    no('ingest', put('wiki/a.md'))
    no('ingest', put('index.md', '# Index'))
  })

  it('the agent writes pages and the index, never sources or the schema', () => {
    ok('agent', put('wiki/a.md'), put('wiki/b.md', 'old'), del('wiki/c.md'), put('index.md', '# Index'))
    no('agent', put('raw/new.md'))
    no('agent', put('raw/sources.json', manifest(1), manifest(2)))
    no('agent', put('SCHEMA.md', '# Schema'))
    no('agent', del('index.md'))
  })

  it('the owner can also edit the schema', () => {
    ok('owner', put('SCHEMA.md', '# Schema'), put('wiki/a.md'))
    no('owner', put('raw/new.md'))
    no('owner', del('SCHEMA.md'))
  })

  it('checks content and size', () => {
    no('agent', put('wiki/a.md', null, 'a\u0000b'))
    no('agent', put('wiki/a.md', null, 'x'.repeat(2 * 1024 * 1024 + 1)))
    no('agent', { path: 'wiki/a.md', op: 'put', before: null })
  })

  it('refuses empty, duplicate, missing-delete and oversized changes', () => {
    no('agent')
    no('agent', put('wiki/a.md'), put('wiki/a.md'))
    no('agent', put('wiki/a.md'), del('wiki/a.md'))
    no('agent', del('wiki/missing.md', null))
    no('agent', ...Array.from({ length: MAX_FILES_PER_CHANGE + 1 }, (_, i) => put(`wiki/p${i}.md`)))
  })
})
