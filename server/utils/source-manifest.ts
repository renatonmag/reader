// The source manifest, `raw/sources.json` (F3): one entry per source, one
// entry per line, appended at the end, keys in a fixed order. Adding a source
// changes one line, so diffs and the append-only check stay simple.
// Plain TS (no Nitro auto-imports).
import { z } from 'zod'

export const MANIFEST_PATH = 'raw/sources.json'

const HASH_FILE = /^[0-9a-f]{64}\.[a-z0-9]{1,5}$/

export const manifestEntrySchema = z.object({
  id: z.string().regex(/^[a-z0-9]{12}$/),
  kind: z.enum(['url', 'pdf', 'text']),
  path: z.string().regex(/^raw\/[a-z0-9]+(-[a-z0-9]+)*\.md$/),
  /** The original's blob file name; absent for pasted text (F5). */
  hash: z.string().regex(HASH_FILE).optional(),
  url: z.string().optional(),
  title: z.string(),
  /** Image blob names, referenced from the markdown as `assets/<name>`. */
  assets: z.array(z.string().regex(HASH_FILE)),
  added: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  snapshot_of: z.string().regex(/^[a-z0-9]{12}$/).optional(),
})

export type ManifestEntry = z.infer<typeof manifestEntrySchema>

const KEY_ORDER = ['id', 'kind', 'path', 'hash', 'url', 'title', 'assets', 'added', 'snapshot_of'] as const

/** A missing or empty file is an empty manifest. Throws on anything malformed. */
export function parseManifest(text: string | null): ManifestEntry[] {
  if (!text?.trim()) return []
  return z.array(manifestEntrySchema).parse(JSON.parse(text))
}

/** An entry as its manifest line (keys in a fixed order), for exact comparisons. */
export function line(entry: ManifestEntry) {
  const ordered: Record<string, unknown> = {}
  for (const k of KEY_ORDER) if (entry[k] !== undefined) ordered[k] = entry[k]
  return JSON.stringify(ordered)
}

export function serializeManifest(entries: ManifestEntry[]) {
  if (!entries.length) return '[]\n'
  return `[\n${entries.map(line).join(',\n')}\n]\n`
}

/** Refuses a new manifest unless it is the old one, unchanged, plus entries at the end. */
export function assertAppendOnly(oldText: string, newText: string) {
  const before = parseManifest(oldText)
  const after = parseManifest(newText)
  if (after.length < before.length) throw new Error('The source manifest can only grow.')
  before.forEach((e, i) => {
    if (line(e) !== line(after[i]!)) throw new Error(`Manifest entry ${e.id} was changed; sources are immutable.`)
  })
  const ids = new Set<string>()
  const paths = new Set<string>()
  for (const e of after) {
    if (ids.has(e.id) || paths.has(e.path)) throw new Error(`Duplicate manifest entry: ${e.id} ${e.path}`)
    ids.add(e.id)
    paths.add(e.path)
  }
}
