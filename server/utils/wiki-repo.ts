// Everything F2 does on disk. One bare git repo per wiki at
// <WIKI_DATA_DIR>/<id>.git; trashed repos under <WIKI_DATA_DIR>/.trash/.
//
// Git runs as the system binary through spawn (argument arrays, no shell),
// with no system or global config, so nothing outside the repo affects it.
// Plain Node imports only (no Nitro auto-imports): the CLI scripts use this too.
import { spawn, execFileSync } from 'node:child_process'
import { accessSync, constants, mkdirSync } from 'node:fs'
import { mkdtemp, readdir, rename, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const ID = /^[a-z0-9]{12}$/
const TIMEOUT_MS = 10_000
const MAX_OUTPUT = 16 * 1024 * 1024

export interface RepoFile {
  path: string
  content: string
}

export class GitError extends Error {
  constructor(
    message: string,
    readonly stderr: string,
  ) {
    super(message)
  }
}

/** Absolute data dir: `WIKI_DATA_DIR`, or `./data/wikis` in dev. */
export function wikiDataDir() {
  return path.resolve(process.env.WIKI_DATA_DIR?.trim() || 'data/wikis')
}

const trashDir = () => path.join(wikiDataDir(), '.trash')

/** The only way to turn a wiki id into a path. Ids are server-generated. */
export function repoPath(id: string) {
  if (!ID.test(id)) throw new Error(`Invalid wiki id: ${JSON.stringify(id)}`)
  return path.join(wikiDataDir(), `${id}.git`)
}

let emptyHome: Promise<string> | undefined

async function gitEnv(extra: Record<string, string> = {}): Promise<NodeJS.ProcessEnv> {
  emptyHome ??= mkdtemp(path.join(os.tmpdir(), 'wiki-git-home-'))
  return {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: await emptyHome,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    LANG: 'C',
    ...extra,
  }
}

/** Runs git and resolves with stdout. `gitDir` is passed as `--git-dir`. */
async function git(
  args: string[],
  opts: { gitDir?: string; input?: string; env?: Record<string, string> } = {},
): Promise<Buffer> {
  const fullArgs = opts.gitDir ? ['--git-dir', opts.gitDir, ...args] : args
  const env = await gitEnv(opts.env)
  return new Promise((resolve, reject) => {
    const child = spawn('git', fullArgs, { env, stdio: ['pipe', 'pipe', 'pipe'], timeout: TIMEOUT_MS })
    const out: Buffer[] = []
    const err: Buffer[] = []
    let size = 0
    child.stdout.on('data', (c: Buffer) => {
      size += c.length
      if (size > MAX_OUTPUT) child.kill()
      else out.push(c)
    })
    child.stderr.on('data', (c: Buffer) => err.push(c))
    child.on('error', reject)
    child.on('close', (code, signal) => {
      const stderr = Buffer.concat(err).toString('utf8').trim()
      if (code === 0) resolve(Buffer.concat(out))
      else reject(new GitError(`git ${args[0]} failed (${signal ?? code}): ${stderr}`, stderr))
    })
    child.stdin.end(opts.input ?? '')
  })
}

const text = async (p: Promise<Buffer>) => (await p).toString('utf8').trim()

async function exists(p: string) {
  return stat(p).then(
    () => true,
    () => false,
  )
}

interface DirNode {
  files: Map<string, string> // name -> blob sha
  dirs: Map<string, DirNode>
}

/** Writes a tree object for `node` (children first) and returns its sha. */
async function writeTree(gitDir: string, node: DirNode): Promise<string> {
  const entries: string[] = []
  for (const [name, sha] of node.files) entries.push(`100644 blob ${sha}\t${name}`)
  for (const [name, child] of node.dirs) entries.push(`040000 tree ${await writeTree(gitDir, child)}\t${name}`)
  // mktree normalizes entry order itself; -z because names come from templates.
  return text(git(['mktree', '-z'], { gitDir, input: entries.map((e) => `${e}\0`).join('') }))
}

function checkRelPath(p: string) {
  const parts = p.split('/')
  if (p.startsWith('/') || parts.some((s) => s === '' || s === '.' || s === '..' || s === '.git')) {
    throw new Error(`Invalid repo path: ${JSON.stringify(p)}`)
  }
  return parts
}

export const wikiRepo = {
  /** Boot check: git is installed and the data dir is writable. Throws if not. */
  ensureReadySync() {
    try {
      execFileSync('git', ['--version'], { stdio: 'ignore' })
    } catch {
      throw new Error('[wiki] The `git` binary is required (F2) but was not found on PATH.')
    }
    const dir = wikiDataDir()
    mkdirSync(path.join(dir, '.trash'), { recursive: true })
    try {
      accessSync(dir, constants.W_OK)
    } catch {
      throw new Error(`[wiki] WIKI_DATA_DIR is not writable: ${dir}`)
    }
  },

  exists: (id: string) => exists(repoPath(id)),

  /**
   * Creates `<id>.git` with one commit on `main` holding `files`, built with
   * plumbing (no working tree). Written to `<id>.git.tmp` first and renamed,
   * so a crash never leaves a half-made repo under the real name.
   */
  async create(id: string, files: RepoFile[], message: string, date = new Date()) {
    const final = repoPath(id)
    const tmp = `${final}.tmp`
    if (await exists(final)) throw new Error(`Repo already exists: ${id}`)
    await rm(tmp, { recursive: true, force: true })
    try {
      // --template= : no sample hooks or other files copied from git's templates.
      await git(['init', '--bare', '--quiet', '--initial-branch=main', '--template=', tmp])
      await git(['config', 'core.hooksPath', '/dev/null'], { gitDir: tmp })

      const root: DirNode = { files: new Map(), dirs: new Map() }
      for (const f of files) {
        const parts = checkRelPath(f.path)
        let node = root
        for (const dir of parts.slice(0, -1)) {
          if (!node.dirs.has(dir)) node.dirs.set(dir, { files: new Map(), dirs: new Map() })
          node = node.dirs.get(dir)!
        }
        const sha = await text(git(['hash-object', '-w', '--stdin'], { gitDir: tmp, input: f.content }))
        node.files.set(parts.at(-1)!, sha)
      }
      const tree = await writeTree(tmp, root)

      const when = `${Math.floor(date.getTime() / 1000)} +0000`
      const commit = await text(
        git(['commit-tree', tree, '-m', message], {
          gitDir: tmp,
          env: {
            GIT_AUTHOR_NAME: 'LLM Wiki',
            GIT_AUTHOR_EMAIL: 'wiki@localhost',
            GIT_AUTHOR_DATE: when,
            GIT_COMMITTER_NAME: 'LLM Wiki',
            GIT_COMMITTER_EMAIL: 'wiki@localhost',
            GIT_COMMITTER_DATE: when,
          },
        }),
      )
      await git(['update-ref', 'refs/heads/main', commit], { gitDir: tmp })
      await rename(tmp, final)
      return commit
    } catch (e) {
      await rm(tmp, { recursive: true, force: true })
      throw e
    }
  },

  /** Every file path on `main`. */
  async listTree(id: string) {
    const out = (await git(['ls-tree', '-r', '-z', '--name-only', 'refs/heads/main'], { gitDir: repoPath(id) })).toString('utf8')
    return out.split('\0').filter(Boolean)
  },

  /** A file on `main`, or null if the path isn't in the tree. */
  async readFile(id: string, filePath: string) {
    const paths = await wikiRepo.listTree(id)
    if (!paths.includes(filePath)) return null
    return (await git(['cat-file', 'blob', `refs/heads/main:${filePath}`], { gitDir: repoPath(id) })).toString('utf8')
  },

  /** Moves the repo to `.trash/<id>-<unix-ts>.git` and returns that path. */
  async trash(id: string) {
    const to = path.join(trashDir(), `${id}-${Math.floor(Date.now() / 1000)}.git`)
    await rename(repoPath(id), to)
    return to
  },

  /** Trashed copies of a wiki's repo, newest first. */
  async trashed(id: string) {
    repoPath(id) // validates id
    const names = await readdir(trashDir()).catch(() => [] as string[])
    return names
      .filter((n) => n.startsWith(`${id}-`) && n.endsWith('.git'))
      .sort()
      .reverse()
      .map((n) => path.join(trashDir(), n))
  },

  /** Moves the newest trashed copy back into place. */
  async restore(id: string) {
    const [latest] = await wikiRepo.trashed(id)
    if (!latest) throw new Error(`No trashed repo for wiki ${id}`)
    if (await exists(repoPath(id))) throw new Error(`A repo for wiki ${id} already exists`)
    await rename(latest, repoPath(id))
  },

  /** Permanently removes one trashed repo. Refuses anything outside `.trash/`. */
  async purge(trashedPath: string) {
    const resolved = path.resolve(trashedPath)
    if (path.dirname(resolved) !== trashDir() || !resolved.endsWith('.git')) {
      throw new Error(`Refusing to purge outside the trash: ${resolved}`)
    }
    await rm(resolved, { recursive: true, force: true })
  },

  /** Rolls back `create` when the row insert fails. Only for a repo made moments ago. */
  async purgeLive(id: string) {
    await rm(repoPath(id), { recursive: true, force: true })
  },

  /** Removes leftover `*.git.tmp` dirs; returns the ids of repos that exist. */
  async sweep() {
    const names = await readdir(wikiDataDir()).catch(() => [] as string[])
    const ids: string[] = []
    for (const n of names) {
      if (n.endsWith('.git.tmp')) await rm(path.join(wikiDataDir(), n), { recursive: true, force: true })
      else if (n.endsWith('.git') && ID.test(n.slice(0, -4))) ids.push(n.slice(0, -4))
    }
    return ids
  },

  /** For tests and debugging: `git log` subjects on main. */
  async log(id: string) {
    const out = await text(git(['log', '--format=%s', 'refs/heads/main'], { gitDir: repoPath(id) }))
    return out ? out.split('\n') : []
  },
}
