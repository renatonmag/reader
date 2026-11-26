// Content-addressed storage for what doesn't belong in the wiki directory (F3): original
// source files and images. Keys are `<wikiId>/<sha256>.<ext>`, so a stored
// file can't change without getting a new key.
//
// P0 backend: a local directory (`BLOB_DATA_DIR`, default ./data/blobs).
// R2 (P1) will implement the same interface.
// Plain Node imports only (no Nitro auto-imports): the CLI scripts use this too.
import { createHash } from 'node:crypto'
import { accessSync, constants, mkdirSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

const WIKI_ID = /^[a-z0-9]{12}$/
/** A blob's file name inside a wiki: the SHA-256 of its bytes plus an extension. */
export const BLOB_NAME = /^[0-9a-f]{64}\.[a-z0-9]{1,5}$/

export interface BlobInfo {
  name: string
  size: number
  mtime: Date
}

export interface BlobStore {
  put(wikiId: string, name: string, bytes: Uint8Array): Promise<void>
  get(wikiId: string, name: string): Promise<Buffer | null>
  has(wikiId: string, name: string): Promise<boolean>
  delete(wikiId: string, name: string): Promise<void>
  /** Every blob of one wiki. */
  list(wikiId: string): Promise<BlobInfo[]>
  /** Removes all of a wiki's blobs (purge). */
  deletePrefix(wikiId: string): Promise<void>
  /** Wiki ids that have blobs. */
  wikis(): Promise<string[]>
}

export function sha256(bytes: Uint8Array | string) {
  return createHash('sha256').update(bytes).digest('hex')
}

/** `<sha256>.<ext>` for these bytes. */
export function blobName(bytes: Uint8Array, ext: string) {
  return `${sha256(bytes)}.${ext}`
}

export function blobDataDir() {
  return path.resolve(process.env.BLOB_DATA_DIR?.trim() || 'data/blobs')
}

/** The only way a blob key becomes a path: both parts are checked first. */
function blobPath(wikiId: string, name?: string) {
  if (!WIKI_ID.test(wikiId)) throw new Error(`Invalid wiki id: ${JSON.stringify(wikiId)}`)
  if (name === undefined) return path.join(blobDataDir(), wikiId)
  if (!BLOB_NAME.test(name)) throw new Error(`Invalid blob name: ${JSON.stringify(name)}`)
  return path.join(blobDataDir(), wikiId, name)
}

const localStore: BlobStore = {
  async put(wikiId, name, bytes) {
    const file = blobPath(wikiId, name)
    if (!name.startsWith(sha256(bytes))) throw new Error(`Blob name does not match its content: ${name}`)
    // Same name means same bytes: nothing to do.
    if (await localStore.has(wikiId, name)) return
    await mkdir(path.dirname(file), { recursive: true })
    // Write then rename, so a crash never leaves a partial file under the real name.
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
    await writeFile(tmp, bytes)
    await rename(tmp, file)
  },

  async get(wikiId, name) {
    return readFile(blobPath(wikiId, name)).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return null
      throw e
    })
  },

  has: (wikiId, name) =>
    stat(blobPath(wikiId, name)).then(
      () => true,
      () => false,
    ),

  delete: (wikiId, name) => rm(blobPath(wikiId, name), { force: true }),

  async list(wikiId) {
    const dir = blobPath(wikiId)
    const names = await readdir(dir).catch(() => [] as string[])
    const out: BlobInfo[] = []
    for (const name of names) {
      if (!BLOB_NAME.test(name)) continue
      const s = await stat(path.join(dir, name))
      out.push({ name, size: s.size, mtime: s.mtime })
    }
    return out
  },

  deletePrefix: (wikiId) => rm(blobPath(wikiId), { recursive: true, force: true }),

  async wikis() {
    const names = await readdir(blobDataDir()).catch(() => [] as string[])
    return names.filter((n) => WIKI_ID.test(n))
  },
}

/** Boot check: the blob dir exists and is writable. Throws if not. */
export function ensureBlobStoreReadySync() {
  const mode = process.env.BLOB_STORE?.trim() || 'local'
  if (mode !== 'local') throw new Error(`[blobs] BLOB_STORE=${mode} is not supported yet (only "local").`)
  const dir = blobDataDir()
  mkdirSync(dir, { recursive: true })
  try {
    accessSync(dir, constants.W_OK)
  } catch {
    throw new Error(`[blobs] BLOB_DATA_DIR is not writable: ${dir}`)
  }
}

export const blobStore: BlobStore = localStore
