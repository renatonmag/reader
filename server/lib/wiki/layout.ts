// Where everything lives under WIKI_DATA_DIR, and the only place a wiki id or
// a path inside a wiki becomes a filesystem path.
//
//   <WIKI_DATA_DIR>/
//     <id>/                         a wiki: SCHEMA.md, index.md, wiki/, raw/
//     .tmp/<id>/                    a wiki being created
//     .journal/<id>/<change>.json   changes written but not fully applied
//     .runs/<runId>/                run stages (F6)
//     .trash/<id>-<unix-ts>/        deleted wikis
import { randomBytes } from 'node:crypto'
import path from 'node:path'

export const ID = /^[a-z0-9]{12}$/
export const MAX_PATH = 500

/** 12 chars of [a-z0-9], for wikis, changes, leases and runs. */
export function newId() {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
  return [...randomBytes(12)].map((b) => alphabet[b % alphabet.length]).join('')
}

/** Absolute data dir: `WIKI_DATA_DIR`, or `./data/wikis` in dev. */
export function dataDir() {
  return path.resolve(process.env.WIKI_DATA_DIR?.trim() || 'data/wikis')
}

function checkId(id: string) {
  if (!ID.test(id)) throw new Error(`Invalid id: ${JSON.stringify(id)}`)
  return id
}

export const wikiDir = (id: string) => path.join(dataDir(), checkId(id))
export const tmpRoot = () => path.join(dataDir(), '.tmp')
export const trashRoot = () => path.join(dataDir(), '.trash')
export const journalRoot = () => path.join(dataDir(), '.journal')
export const runsRoot = () => path.join(dataDir(), '.runs')
export const journalDir = (id: string) => path.join(journalRoot(), checkId(id))
export const runDir = (runId: string) => path.join(runsRoot(), checkId(runId))

/**
 * Splits a path inside a wiki into its segments, or returns null if it isn't
 * one: relative, `/`-separated, no empty, `.` or `..` segments, nothing hidden
 * (no segment starting with `.`), no backslashes or control characters.
 */
export function pathSegments(p: unknown): string[] | null {
  if (typeof p !== 'string' || !p || p.length > MAX_PATH) return null
  if (p.startsWith('/') || /[\\\u0000-\u001f\u007f]/.test(p)) return null
  const parts = p.split('/')
  if (parts.some((s) => s === '' || s.startsWith('.'))) return null
  return parts
}

/** The absolute path of `rel` inside `root`, or null if `rel` isn't a valid wiki path. */
export function resolveIn(root: string, rel: string): string | null {
  const parts = pathSegments(rel)
  if (!parts) return null
  const abs = path.join(root, ...parts)
  return abs.startsWith(root + path.sep) ? abs : null
}
