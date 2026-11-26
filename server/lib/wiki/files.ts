// Filesystem primitives for wiki directories. Writes are atomic per file
// (temp file, fsync, rename, fsync the directory). Symlinks are never
// followed: anything that isn't a regular file or directory is refused.
//
// Writes use the sync fs API on purpose: the files are small markdown, the
// boot sweep needs to replay changes before the server takes requests (a
// Nitro plugin can't await), and one code path for both is worth a few
// milliseconds of blocking.
import { randomBytes } from 'node:crypto'
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeSync,
} from 'node:fs'
import path from 'node:path'

const isMissing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT'

function lstatOrNull(p: string) {
  try {
    return lstatSync(p)
  } catch (e) {
    if (isMissing(e)) return null
    throw e
  }
}

/** Throws if any existing component of `abs` below `root` is a symlink or not a directory. */
export function assertPlainPath(root: string, abs: string) {
  const rel = path.relative(root, abs)
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`Outside the wiki: ${abs}`)
  const parts = rel.split(path.sep)
  let p = root
  for (const [i, part] of parts.entries()) {
    p = path.join(p, part)
    const st = lstatOrNull(p)
    if (!st) return
    const last = i === parts.length - 1
    if (st.isSymbolicLink() || (!last && !st.isDirectory()) || (last && !st.isFile() && !st.isDirectory())) {
      throw new Error(`Not a plain file or directory: ${p}`)
    }
  }
}

export function fsyncDir(dir: string) {
  const fd = openSync(dir, 'r')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

/** True if `abs` is a regular file (never follows a symlink). */
export function isFile(abs: string) {
  return !!lstatOrNull(abs)?.isFile()
}

export function exists(abs: string) {
  return lstatOrNull(abs) !== null
}

/** A regular file's text, or null if it's missing. Refuses symlinks along the way. */
export function readText(root: string, abs: string): string | null {
  assertPlainPath(root, abs)
  if (!isFile(abs)) return null
  return readFileSync(abs, 'utf8')
}

/** Writes `content` to `abs` atomically, creating parent directories. */
export function writeAtomic(root: string, abs: string, content: string | Uint8Array) {
  assertPlainPath(root, abs)
  const dir = path.dirname(abs)
  mkdirSync(dir, { recursive: true })
  assertPlainPath(root, dir)
  // Hidden name, so a crash mid-write leaves nothing a listing would show.
  const tmp = path.join(dir, `.${path.basename(abs)}.${randomBytes(4).toString('hex')}.tmp`)
  const fd = openSync(tmp, 'wx', 0o644)
  try {
    const buf = typeof content === 'string' ? Buffer.from(content, 'utf8') : content
    for (let off = 0; off < buf.length; ) off += writeSync(fd, buf, off)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(tmp, abs)
  fsyncDir(dir)
}

/** Removes a file if it's there, and the parent directories it leaves empty, up to `root`. */
export function removeFile(root: string, abs: string) {
  assertPlainPath(root, abs)
  if (!exists(abs)) return
  rmSync(abs)
  let dir = path.dirname(abs)
  while (dir !== root && dir.startsWith(root + path.sep)) {
    if (readdirSync(dir).length) break
    rmdirSync(dir)
    dir = path.dirname(dir)
  }
  fsyncDir(dir)
}

/** Every regular file under `root`, as sorted `/`-separated relative paths. Hidden entries and symlinks are skipped. */
export function listFiles(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string, prefix: string) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch (e) {
      if (isMissing(e)) return
      throw e
    }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue
      const rel = prefix ? `${prefix}/${e.name}` : e.name
      if (e.isDirectory()) walk(path.join(dir, e.name), rel)
      else if (e.isFile()) out.push(rel)
    }
  }
  walk(root, '')
  return out.sort()
}

/** Directory names directly under `dir` (empty if it doesn't exist). */
export function listDirs(dir: string) {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
  } catch (e) {
    if (isMissing(e)) return []
    throw e
  }
}

export function removeTree(abs: string) {
  rmSync(abs, { recursive: true, force: true })
}

/** Renames `from` to `to` and syncs both parent directories. */
export function move(from: string, to: string) {
  mkdirSync(path.dirname(to), { recursive: true })
  renameSync(from, to)
  fsyncDir(path.dirname(from))
  if (path.dirname(to) !== path.dirname(from)) fsyncDir(path.dirname(to))
}
