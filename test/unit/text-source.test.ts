// F5: the paste rules (shared/paste-rules.ts) and the owner's text-source
// rule in the storage library (storage S.14).
import { describe, expect, it } from 'vitest'
import { cleanHref, cleanText, htmlText } from '../../shared/paste-rules'
import { ChangeRuleError } from '../../server/lib/wiki/errors'
import { checkChange, type PlannedOp } from '../../server/lib/wiki/rules'

describe('paste rules', () => {
  it('keeps safe links and drops tracking parameters', () => {
    expect(cleanHref('https://example.com/a?id=2&utm_source=news&fbclid=x')).toBe('https://example.com/a?id=2')
    expect(cleanHref('https://example.com/a?id=2')).toBe('https://example.com/a?id=2')
    expect(cleanHref('mailto:ana@example.com')).toBe('mailto:ana@example.com')
    expect(cleanHref('#section-2')).toBe('#section-2')
    for (const bad of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'vbscript:x', '/relative', '']) {
      expect(cleanHref(bad)).toBeNull()
    }
  })

  it('reads the text out of raw HTML, without scripts', () => {
    expect(htmlText('<div><script>evil()</script><b>Bold</b> &amp; <i>more</i></div>')).toBe('Bold & more')
  })

  it('cleans a messy paste', () => {
    const c = cleanText(
      [
        '# Pricing notes',
        '',
        'See [the deck](https://x.com/d?utm_campaign=q4&page=2) and [this](javascript:alert(1)).',
        '',
        '![Revenue chart](https://tracker.example/pixel.png) <span style="color:red">red</span>',
        '',
        '<iframe src="https://evil.example"></iframe>',
        '',
        '<script>steal()</script>',
        '',
        '[ref]: data:text/html,evil',
        '',
        'A [reference link][ref] here.',
        '',
      ].join('\n'),
    )
    expect(c.changed).toBe(true)
    expect(c.title).toBe('Pricing notes')
    expect(c.markdown).toContain('[the deck](https://x.com/d?page=2)')
    expect(c.markdown).toContain('and this.')
    expect(c.markdown).toContain('*\\[Image: Revenue chart]*')
    expect(c.markdown).toContain('A reference link here.')
    for (const gone of ['<', 'javascript', 'data:', 'utm_', 'steal', 'pixel.png', 'iframe']) expect(c.markdown).not.toContain(gone)
  })

  it('keeps markdown the rules don’t touch byte for byte', () => {
    const md = '# Title\n\n* a\n* b\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n```js\nconst x = 1\n```\n\n> quote with **bold** and `code`\n'
    const c = cleanText(md)
    expect(c.changed).toBe(false)
    expect(c.markdown).toBe(md)
  })

  it('tidies whitespace and invisible characters', () => {
    expect(cleanText('a b​ c   \n\n\n\nd').markdown).toBe('a b c\n\nd\n')
  })

  it('fences pasted front matter', () => {
    const c = cleanText('---\ntitle: x\n---\nBody line\n')
    expect(c.markdown).toBe('```yaml\ntitle: x\n```\n\nBody line\n')
    expect(c.title).toBe('Body line')
  })

  it('takes the title from the first # heading, else the first line, else Untitled', () => {
    expect(cleanText('Intro text\n\n# Real title\n\nBody').title).toBe('Real title')
    expect(cleanText('First line of a long note\nsecond line').title).toBe('First line of a long note')
    expect(cleanText(`${'word '.repeat(60)}`).title.length).toBeLessThanOrEqual(120)
    expect(cleanText('#\n').title).toBe('Untitled')
    expect(cleanText('').title).toBe('Untitled')
  })

  it('counts words outside the title, and hashes the body without it', () => {
    const a = cleanText('# One title\n\nThe same three words\n')
    const b = cleanText('# Another title\n\nThe same three words\n')
    expect(a.wordCount).toBe(4)
    expect(a.hashInput).toBe(b.hashInput)
    expect(cleanText('#\n').wordCount).toBe(0)
  })
})

const entry = (id: string, kind: 'text' | 'url' | 'pdf', path: string, title = 't') => ({ id, kind, path, title, assets: [], added: '2026-11-26' })
const manifest = (...entries: ReturnType<typeof entry>[]) => `[\n${entries.map((e) => JSON.stringify(e)).join(',\n')}\n]\n`

const TEXT = entry('aaaaaaaaaaaa', 'text', 'raw/text-2026-11-26.md', 'Untitled')
const URL_ = entry('bbbbbbbbbbbb', 'url', 'raw/article.md', 'Article')
const NEW = entry('cccccccccccc', 'text', 'raw/text-2026-11-26-2.md', 'Untitled')
const current = manifest(URL_, TEXT)

const put = (path: string, before: string | null, content = 'x'): PlannedOp => ({ path, op: 'put', content, before })
const del = (path: string, before = 'x'): PlannedOp => ({ path, op: 'delete', before })
const ok = (ops: PlannedOp[], m: string | null = current) => expect(() => checkChange('owner', ops, { manifest: m })).not.toThrow()
const no = (ops: PlannedOp[], m: string | null = current) => expect(() => checkChange('owner', ops, { manifest: m })).toThrow(ChangeRuleError)

describe('owner rule for text sources', () => {
  it('lets the owner save a text source, with or without a title change', () => {
    ok([put(TEXT.path, 'old')])
    ok([put(TEXT.path, 'old'), put('raw/sources.json', current, manifest(URL_, { ...TEXT, title: 'Pricing notes' }))])
  })

  it('lets the owner add a text source at the end of the manifest', () => {
    ok([put(NEW.path, null), put('raw/sources.json', current, manifest(URL_, TEXT, NEW))])
    no([put(NEW.path, null), put('raw/sources.json', current, manifest(NEW, URL_, TEXT))])
    no([put('raw/other.md', null), put('raw/sources.json', current, manifest(URL_, TEXT, { ...NEW, kind: 'url' }))])
    no([put(NEW.path, null)])
  })

  it('lets the owner delete a text source with its manifest line', () => {
    ok([del(TEXT.path), put('raw/sources.json', current, manifest(URL_))])
    no([del(TEXT.path)])
    no([put('raw/sources.json', current, manifest(URL_))])
  })

  it('keeps URL and PDF sources immutable', () => {
    no([put(URL_.path, 'old')])
    no([del(URL_.path), put('raw/sources.json', current, manifest(TEXT))])
    no([put(URL_.path, 'old'), put('raw/sources.json', current, manifest({ ...URL_, title: 'New' }, TEXT))])
    // Calling it text in the new manifest doesn't help: the kind comes from the manifest on disk.
    no([put(URL_.path, 'old'), put('raw/sources.json', current, manifest({ ...URL_, kind: 'text' }, TEXT))])
  })

  it('allows only the title of a text entry to change', () => {
    no([put(TEXT.path, 'old'), put('raw/sources.json', current, manifest(URL_, { ...TEXT, path: 'raw/moved.md' }))])
    no([put(TEXT.path, 'old'), put('raw/sources.json', current, manifest(URL_, { ...TEXT, added: '2020-01-01' }))])
    no([put(TEXT.path, 'old'), put('raw/sources.json', current, manifest(TEXT, URL_))])
    // A title change must come with the file.
    no([put('raw/sources.json', current, manifest(URL_, { ...TEXT, title: 'x' }))])
  })

  it('refuses source edits when the manifest on disk is unknown', () => {
    no([put(TEXT.path, 'old')], null)
  })

  it('leaves the ingest rules as they were', () => {
    expect(() => checkChange('ingest', [put(TEXT.path, 'old')])).toThrow(ChangeRuleError)
    expect(() => checkChange('ingest', [put('raw/sources.json', current, manifest(URL_, { ...TEXT, title: 'x' }))])).toThrow(ChangeRuleError)
  })
})
