// Who may change which files of a wiki, and how. Pure: the caller passes what
// exists now. `changes.ts` checks every change against these rules before
// anything is written.
import { assertAppendOnly, MANIFEST_PATH } from '../../utils/source-manifest'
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
  owner: { page: { add: true, replace: true, delete: true }, index: { replace: true }, schema: { replace: true } },
}

function checkContent(p: string, content: string | undefined) {
  if (typeof content !== 'string') throw new ChangeRuleError(`No content for ${p}.`, p)
  if (content.includes('\u0000')) throw new ChangeRuleError(`${p} is not text.`, p)
  if (Buffer.byteLength(content) > MAX_FILE_BYTES) throw new ChangeRuleError(`${p} is over ${MAX_FILE_BYTES / 1024 / 1024} MB.`, p)
}

/** Throws `ChangeRuleError` unless `actor` may make every one of `ops`. */
export function checkChange(actor: ChangeActor, ops: PlannedOp[]) {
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
    if (area === 'manifest') {
      try {
        assertAppendOnly(op.before ?? '', op.content!)
      } catch (e) {
        throw new ChangeRuleError((e as Error).message, op.path)
      }
    }
  }
}
