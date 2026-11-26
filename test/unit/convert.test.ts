import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createSlugger, headingSlug } from '../../shared/heading-anchor'
import { canonicalForm, extractHtml, tidy } from '../../server/utils/ingest/convert'
import { pickImageUrl, sniffImage } from '../../server/utils/ingest/images'
import { assertAppendOnly, serializeManifest, type ManifestEntry } from '../../server/utils/source-manifest'
import { sourceSlug } from '../../server/utils/sources'

describe('heading anchors', () => {
  it('slugs like GitHub', () => {
    expect(headingSlug('Model Architecture (v2)')).toBe('model-architecture-v2')
    expect(headingSlug('  What’s new?  ')).toBe('whats-new')
    expect(headingSlug('Ação & reação')).toBe('ação--reação')
    expect(headingSlug('日本語の見出し')).toBe('日本語の見出し')
  })
  it('numbers repeats in order', () => {
    const s = createSlugger()
    expect([s('Intro'), s('Intro'), s('Intro-1'), s('Intro')]).toEqual(['intro', 'intro-1', 'intro-1-1', 'intro-2'])
  })
})

describe('canonicalForm', () => {
  it('drops tracking parameters and the fragment', () => {
    expect(canonicalForm(new URL('https://Example.com/a?utm_source=x&b=1&fbclid=y#top'))).toBe('https://example.com/a?b=1')
    expect(canonicalForm(new URL('https://example.com/a?utm_medium=z'))).toBe('https://example.com/a')
  })
})

describe('sourceSlug', () => {
  it('uses the title, falls back to the URL, avoids collisions', () => {
    expect(sourceSlug('Café: déjà vu!', null, new Set())).toBe('cafe-deja-vu')
    expect(sourceSlug('🎉', new URL('https://example.com/pricing'), new Set())).toBe('example-com-pricing')
    expect(sourceSlug('A', null, new Set(['a', 'a-2']))).toBe('a-3')
    expect(sourceSlug('x'.repeat(80), null, new Set()).length).toBe(60)
  })
})

describe('sniffImage', () => {
  const pad = (b: number[]) => new Uint8Array([...b, ...new Array(16).fill(0)])
  it('recognises allowed types by their bytes', () => {
    expect(sniffImage(pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('png')
    expect(sniffImage(pad([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpg')
    expect(sniffImage(pad([...Buffer.from('GIF89a')]))).toBe('gif')
    expect(sniffImage(pad([...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WEBP')]))).toBe('webp')
    expect(sniffImage(pad([0, 0, 0, 0x1c, ...Buffer.from('ftypavif')]))).toBe('avif')
  })
  it('rejects SVG and HTML posing as an image', () => {
    expect(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>'))).toBeNull()
    expect(sniffImage(Buffer.from('<!doctype html><html><body>hi</body></html>'))).toBeNull()
  })
})

describe('pickImageUrl', () => {
  it('takes the largest srcset width up to 2000px', () => {
    expect(pickImageUrl('a.jpg', 'b-800.jpg 800w, b-1600.jpg 1600w, b-3000.jpg 3000w')).toBe('b-1600.jpg')
    expect(pickImageUrl('a.jpg', 'b.jpg 1x, b@2x.jpg 2x')).toBe('b@2x.jpg')
    expect(pickImageUrl('a.jpg', null)).toBe('a.jpg')
  })
})

describe('manifest', () => {
  const entry = (id: string, n: number): ManifestEntry => ({
    id,
    kind: 'url',
    path: `raw/s-${n}.md`,
    hash: `${'a'.repeat(64)}.html`,
    url: 'https://example.com/',
    title: `S ${n}`,
    assets: [],
    added: '2026-11-26',
  })
  it('is one entry per line', () => {
    const text = serializeManifest([entry('aaaaaaaaaaa1', 1), entry('aaaaaaaaaaa2', 2)])
    expect(text.split('\n')).toHaveLength(5)
  })
  it('only grows', () => {
    const one = serializeManifest([entry('aaaaaaaaaaa1', 1)])
    const two = serializeManifest([entry('aaaaaaaaaaa1', 1), entry('aaaaaaaaaaa2', 2)])
    expect(() => assertAppendOnly(one, two)).not.toThrow()
    expect(() => assertAppendOnly(two, one)).toThrow()
    expect(() => assertAppendOnly(one, serializeManifest([{ ...entry('aaaaaaaaaaa1', 1), title: 'Edited' }]))).toThrow()
    expect(() => assertAppendOnly(one, serializeManifest([entry('aaaaaaaaaaa1', 1), entry('aaaaaaaaaaa1', 3)]))).toThrow()
  })
})

// Golden files: test/fixtures/ingest/<name>.html → <name>.md. Set UPDATE_GOLDEN=1 to rewrite them.
describe('converter golden files', () => {
  const dir = path.join(__dirname, '..', 'fixtures', 'ingest')
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.html'))) {
    it(file, () => {
      const name = file.slice(0, -5)
      const html = readFileSync(path.join(dir, file), 'utf8')
      const url = new URL(`https://example.com/${name}`)
      const x = extractHtml(html, url)
      const actual = x
        ? `<!-- ${JSON.stringify(x.meta)} words=${x.wordCount} images=${JSON.stringify(x.imageUrls)} -->\n\n${tidy(x.render(new Map(x.imageUrls.map((u, i) => [u, i === 0 ? `${'0'.repeat(64)}.png` : null]))))}\n`
        : 'null\n'
      const golden = path.join(dir, `${name}.md`)
      if (process.env.UPDATE_GOLDEN || !existsSync(golden)) writeFileSync(golden, actual)
      expect(actual).toBe(readFileSync(golden, 'utf8'))
      // No raw HTML ever (autolinks aside).
      expect(actual.replace(/^<!--.*-->$/m, '').replace(/<https?:[^>\s]+>/g, '')).not.toMatch(/<\/?[a-z][\w-]*[\s>/]/i)
    })
  }
})
