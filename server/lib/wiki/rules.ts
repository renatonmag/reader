// Who may change which files of a wiki, and how. Pure: the caller passes what
// exists now. `changes.ts` checks every change against these rules before
// anything is written.
import { assertAppendOnly, line, MANIFEST_PATH, parseManifest, type ManifestEntry } from '../../utils/source-manifest'
import { ChangeRuleError } from './errors'
import { pathSegments } from './layout'

export type ChangeActor = 'ingest' | 'agent' | 'owner'

export interface PlannedOp {
  path: string
  op: 'put' | 'delete'
  content?: string
  /** The file's current content, or null if it doesn't exist. */
  before: string | null
}

export const MAX_FILE_BYTES = 2 * 1024 * 1024
export const MAX_FILES_PER_CHANGE = 200

const SLUG_MD = /^[a-z0-9]+(-[a-z0-9]+)*\.md$/
const SLUG_DIR = /^[a-z0-9]+(-[a-z0-9]+)*$/

type Area = 'source' | 'manifest' | 'page' | 'index' | 'schema'

/** What kind of file a path is, or null if no file may live there. */
export function areaOf(p: string): Area | null {
  const parts = pathSegments(p)
  if (!parts) return null
  if (p === MANIFEST_PATH) return 'manifest'
  if (p === 'index.md') return 'index'
  if (p === 'SCHEMA.md') return 'schema'
  if (parts[0] === 'raw' && parts.length === 2 && SLUG_MD.test(parts[1]!)) return 'source'
  if (parts[0] === 'wiki' && parts.length >= 2 && SLUG_MD.test(parts.at(-1)!) && parts.slice(1, -1).every((d) => SLUG_DIR.test(d))) {
    return 'page'
  }
  return null
}

type Allowed = { add?: true; replace?: true; delete?: true }

const POLICY: Record<ChangeActor, Partial<Record<Area, Allowed>>> = {
  ingest: { source: { add: true }, manifest: { add: true, replace: true } },
  agent: { page: { add: true, replace: true, delete: true }, index: { replace: true } },
  // F5: the owner edits pasted-text sources in place; `checkTextSourceEdit` narrows this to `kind: "text"`.
  owner: {
    page: { add: true, replace: true, delete: true },
    index: { replace: true },
    schema: { replace: true },
    source: { add: true, replace: true, delete: true },
    manifest: { replace: true },
  },
}

function checkContent(p: string, content: string | undefined) {
  if (typeof content !== 'string') throw new ChangeRuleError(`No content for ${p}.`, p)
  if (content.includes('\u0000')) throw new ChangeRuleError(`${p} is not text.`, p)
  if (Buffer.byteLength(content) > MAX_FILE_BYTES) throw new ChangeRuleError(`${p} is over ${MAX_FILE_BYTES / 1024 / 1024} MB.`, p)
}

export interface RuleContext {
  /** The manifest on disk now. Needed for `owner` changes under `raw/` (F5 text sources). */
  manifest?: string | null
}

/**
 * The owner's edits to pasted-text sources (F5, storage S.14). Only entries
 * that are `kind: "text"` in the manifest *on disk* (or, for an add, the new
 * entry) qualify, so a change can't make a URL or PDF source editable. In the
 * manifest, every other entry stays byte-identical, an edited entry may only
 * change its `title`, an entry may only be removed when its file is deleted
 * in the same change, and new entries go at the end.
 */
export function checkTextSourceEdit(ops: PlannedOp[], currentManifest: string | null) {
  const fail = (msg: string, p: string) => {
    throw new ChangeRuleError(msg, p)
  }
  let before: ManifestEntry[]
  let after: ManifestEntry[]
  const manifestOp = ops.find((o) => o.path === MANIFEST_PATH)
  try {
    before = parseManifest(currentManifest)
    after = manifestOp ? (manifestOp.op === 'delete' ? fail('The source manifest can’t be deleted.', MANIFEST_PATH) : parseManifest(manifestOp.content!)) : before
  } catch (e) {
    if (e instanceof ChangeRuleError) throw e
    throw new ChangeRuleError(`The source manifest is not valid: ${(e as Error).message}`, MANIFEST_PATH)
  }
  const sourceOps = new Map(ops.filter((o) => areaOf(o.path) === 'source').map((o) => [o.path, o]))
  const beforeById = new Map(before.map((e) => [e.id, e]))
  const afterById = new Map(after.map((e) => [e.id, e]))

  // Entries that stay must keep their order; removed ones must be text sources whose file goes too.
  const kept = before.filter((e) => afterById.has(e.id))
  after.slice(0, kept.length).forEach((e, i) => {
    if (e.id !== kept[i]!.id) fail('Manifest entries can’t be reordered; new ones go at the end.', MANIFEST_PATH)
  })
  for (const e of before) {
    const next = afterById.get(e.id)
    if (!next) {
      if (e.kind !== 'text') fail(`Manifest entry ${e.id} can’t be removed; only pasted-text sources can.`, MANIFEST_PATH)
      if (sourceOps.get(e.path)?.op !== 'delete') fail(`Manifest entry ${e.id} is removed but ${e.path} isn’t deleted.`, e.path)
      continue
    }
    if (line(e) === line(next)) continue
    if (e.kind !== 'text') fail(`Manifest entry ${e.id} was changed; this source is immutable.`, MANIFEST_PATH)
    if (line({ ...e, title: next.title }) !== line(next)) fail(`Only the title of manifest entry ${e.id} may change.`, MANIFEST_PATH)
    if (sourceOps.get(e.path)?.op !== 'put') fail(`Manifest entry ${e.id} changes but ${e.path} isn’t saved with it.`, e.path)
  }
  const ids = new Set<string>()
  const paths = new Set<string>()
  for (const e of after) {
    if (ids.has(e.id) || paths.has(e.path)) fail(`Duplicate manifest entry: ${e.id} ${e.path}`, MANIFEST_PATH)
    ids.add(e.id)
    paths.add(e.path)
    if (beforeById.has(e.id)) continue
    if (e.kind !== 'text') fail(`The owner can only add pasted-text sources, not ${e.kind}.`, MANIFEST_PATH)
    const op = sourceOps.get(e.path)
    if (op?.op !== 'put' || op.before !== null) fail(`New manifest entry ${e.id} needs its file ${e.path} added with it.`, e.path)
  }

  // Every source file touched must belong to a text entry, in the right state.
  const textBefore = new Map(before.filter((e) => e.kind === 'text').map((e) => [e.path, e]))
  const textAfter = new Map(after.filter((e) => e.kind === 'text').map((e) => [e.path, e]))
  for (const op of sourceOps.values()) {
    if (op.op === 'delete') {
      if (!textBefore.has(op.path) || textAfter.has(op.path)) fail(`Can’t delete ${op.path}: only a pasted-text source, with its manifest entry.`, op.path)
    } else if (op.before === null) {
      if (textBefore.has(op.path) || !textAfter.has(op.path)) fail(`Can’t add ${op.path} without a new pasted-text manifest entry.`, op.path)
    } else if (!textBefore.has(op.path) || !textAfter.has(op.path)) {
      fail(`Sources are immutable: ${op.path} isn’t a pasted-text source.`, op.path)
    }
  }
}

/** Throws `ChangeRuleError` unless `actor` may make every one of `ops`. */
export function checkChange(actor: ChangeActor, ops: PlannedOp[], ctx: RuleContext = {}) {
  if (!ops.length) throw new ChangeRuleError('A change needs at least one file.')
  if (ops.length > MAX_FILES_PER_CHANGE) throw new ChangeRuleError(`A change can touch at most ${MAX_FILES_PER_CHANGE} files.`)
  const seen = new Set<string>()
  for (const op of ops) {
    if (seen.has(op.path)) throw new ChangeRuleError(`${op.path} appears twice in one change.`, op.path)
    seen.add(op.path)
    const area = areaOf(op.path)
    if (!area) throw new ChangeRuleError(`Not allowed: ${op.path}`, op.path)
    const allowed = POLICY[actor][area] ?? {}
    if (op.op === 'delete') {
      if (op.before === null) throw new ChangeRuleError(`${op.path} doesn't exist.`, op.path)
      if (!allowed.delete) throw new ChangeRuleError(`${actor} can't delete ${op.path}.`, op.path)
      continue
    }
    checkContent(op.path, op.content)
    if (op.before === null && !allowed.add) throw new ChangeRuleError(`${actor} can't add ${op.path}.`, op.path)
    if (op.before !== null && !allowed.replace) {
      throw new ChangeRuleError(area === 'source' ? `Sources are immutable: ${op.path} already exists.` : `${actor} can't replace ${op.path}.`, op.path)
    }
    if (area === 'manifest' && actor !== 'owner') {
      try {
        assertAppendOnly(op.before ?? '', op.content!)
      } catch (e) {
        throw new ChangeRuleError((e as Error).message, op.path)
      }
    }
  }
  if (actor === 'owner' && ops.some((o) => o.path === MANIFEST_PATH || areaOf(o.path) === 'source')) {
    const manifestOp = ops.find((o) => o.path === MANIFEST_PATH)
    checkTextSourceEdit(ops, ctx.manifest !== undefined ? ctx.manifest : (manifestOp?.before ?? null))
  }
}
