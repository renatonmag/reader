// A run's workspace (PRD *The workspace copy*): `<AGENT_RUN_DIR>/<runId>/`
// holds `wiki/`, a copy of the live wiki that the agent may change freely,
// and `sock/`, where the model proxy listens. At the end the copy is compared
// with the hashes taken when it was made, and only changes to pages and the
// index are kept.
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { areaOf } from '../wiki/rules'
import { listFiles } from '../wiki/files'
import { ID, wikiDir } from '../wiki/layout'
import { agentRunRoot } from './config'

/** path → sha256 of every file copied. */
export type Hashes = Map<string, string>

const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')

export function runPaths(runId: string) {
  if (!ID.test(runId)) throw new Error(`Invalid run id: ${JSON.stringify(runId)}`)
  const dir = path.join(agentRunRoot(), runId)
  return { dir, wiki: path.join(dir, 'wiki'), sock: path.join(dir, 'sock') }
}

/** The container runs as uid 1000; if the host user isn't, the copy must be writable by it. */
const openUp = process.getuid?.() !== 1000

export function makeRunDir(runId: string) {
  const p = runPaths(runId)
  rmSync(p.dir, { recursive: true, force: true })
  mkdirSync(p.wiki, { recursive: true })
  mkdirSync(p.sock, { recursive: true })
  if (openUp) for (const d of [p.dir, p.wiki, p.sock]) chmodSync(d, 0o777)
  return p
}

export function removeRunDir(runId: string) {
  rmSync(runPaths(runId).dir, { recursive: true, force: true })
}

/** Run directories on disk (for the sweep). */
export function runDirIds() {
  try {
    return readdirSync(agentRunRoot()).filter((n) => ID.test(n))
  } catch {
    return []
  }
}

/** Copies the live wiki into the run's `wiki/` and returns the hash of every file copied. */
export function copyWiki(wikiId: string, dest: string): Hashes {
  const src = wikiDir(wikiId)
  const hashes: Hashes = new Map()
  for (const rel of listFiles(src)) {
    const to = path.join(dest, ...rel.split('/'))
    mkdirSync(path.dirname(to), { recursive: true })
    copyFileSync(path.join(src, ...rel.split('/')), to)
    hashes.set(rel, sha256(readFileSync(to)))
  }
  if (openUp) chmodTree(dest)
  return hashes
}

function chmodTree(dir: string) {
  chmodSync(dir, 0o777)
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) chmodTree(p)
    else if (e.isFile()) chmodSync(p, 0o666)
  }
}

export interface Entry {
  kind: 'file' | 'symlink' | 'other'
  hash?: string
  size: number
}

/** Everything under `root`, hidden entries and symlinks included (never followed). */
export function scanTree(root: string): Map<string, Entry> {
  const out = new Map<string, Entry>()
  const walk = (dir: string, prefix: string) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name
      const abs = path.join(dir, e.name)
      if (e.isDirectory()) walk(abs, rel)
      else if (e.isSymbolicLink()) out.set(rel, { kind: 'symlink', size: 0 })
      else if (e.isFile()) {
        const buf = readFileSync(abs)
        out.set(rel, { kind: 'file', hash: sha256(buf), size: buf.length })
      } else out.set(rel, { kind: 'other', size: 0 })
    }
  }
  walk(root, '')
  return out
}

export const treeBytes = (tree: Map<string, Entry>) => [...tree.values()].reduce((n, e) => n + e.size, 0)

export interface CopyChange {
  path: string
  op: 'add' | 'update' | 'delete'
}

/** Every file added, changed or deleted in the copy since `before`. Symlinks and other non-files count as changes. */
export function diffCopy(before: Hashes, after: Map<string, Entry>): CopyChange[] {
  const out: CopyChange[] = []
  for (const [p, e] of after) {
    const was = before.get(p)
    if (was === undefined) out.push({ path: p, op: 'add' })
    else if (e.kind !== 'file' || e.hash !== was) out.push({ path: p, op: 'update' })
  }
  for (const p of before.keys()) if (!after.has(p)) out.push({ path: p, op: 'delete' })
  return out.sort((a, b) => a.path.localeCompare(b.path))
}

/** Pages (`wiki/**\/*.md` with valid names) and `index.md`: the only files a run may change. */
export const isRunWritable = (p: string) => {
  const area = areaOf(p)
  return area === 'page' || area === 'index'
}

/** Splits changes into the ones a run may keep and the ignored ones (anything else, or not a regular file). */
export function filterChanges(changes: CopyChange[], after: Map<string, Entry>) {
  const kept: CopyChange[] = []
  const ignored: string[] = []
  for (const c of changes) {
    const e = after.get(c.path)
    const plain = c.op === 'delete' || e?.kind === 'file'
    if (plain && isRunWritable(c.path)) kept.push(c)
    else ignored.push(c.path)
  }
  return { kept, ignored }
}

/** The run-writable files of the copy and their hashes, for live `page.written` detection. */
export function scanPages(copyRoot: string): Map<string, string> {
  const out = new Map<string, string>()
  const consider = (rel: string) => {
    const abs = path.join(copyRoot, ...rel.split('/'))
    try {
      const st = lstatSync(abs)
      if (st.isFile()) out.set(rel, sha256(readFileSync(abs)))
    } catch {
      /* gone */
    }
  }
  consider('index.md')
  const walk = (dir: string, prefix: string) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const rel = `${prefix}/${e.name}`
      if (e.isDirectory()) walk(path.join(dir, e.name), rel)
      else if (e.isFile() && isRunWritable(rel)) consider(rel)
    }
  }
  walk(path.join(copyRoot, 'wiki'), 'wiki')
  return out
}

/**
 * A page from the copy, for the draft preview (F6.19): only a run-writable
 * path, only a regular file, no symlink anywhere on the way, and only if it
 * resolves inside the copy. Null otherwise.
 */
export function readDraft(copyRoot: string, rel: string): { markdown: string; mtime: Date } | null {
  if (!isRunWritable(rel)) return null
  let root: string
  try {
    root = realpathSync(copyRoot)
  } catch {
    return null
  }
  let p = root
  for (const part of rel.split('/')) {
    p = path.join(p, part)
    let st
    try {
      st = lstatSync(p)
    } catch {
      return null
    }
    if (st.isSymbolicLink()) return null
  }
  try {
    const real = realpathSync(p)
    if (!real.startsWith(root + path.sep)) return null
    const st = statSync(real)
    if (!st.isFile() || st.size > 2 * 1024 * 1024) return null
    return { markdown: readFileSync(real, 'utf8'), mtime: st.mtime }
  } catch {
    return null
  }
}

/** Reads a file of the copy as text (the finish step, after the filter said it's a plain page). */
export const readCopy = (copyRoot: string, rel: string) => readFileSync(path.join(copyRoot, ...rel.split('/')), 'utf8')
