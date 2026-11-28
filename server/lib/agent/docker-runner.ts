// The Docker sandbox (PRD *The container*): one container per run, started
// with the Docker CLI. The runner inside (`docker/agent/runner.mjs`) reads the
// input JSON on stdin and writes the SDK's messages to stdout, one per line.
import { execFile, spawn } from 'node:child_process'
import { appendFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { agentImage } from './config'
import type { AgentRunner, RunSpec, SDKMessage } from './runner'
import { RunFailure } from './runner'

const exec = promisify(execFile)

export const containerName = (runId: string) => `llmwiki-run-${runId}`
export const RUN_LABEL = 'llmwiki.run'

/** The env the container gets: these five, nothing else. */
export const CONTAINER_ENV = {
  HOME: '/home/agent',
  ANTHROPIC_BASE_URL: 'http://127.0.0.1:8080',
  ANTHROPIC_API_KEY: 'sandbox-placeholder',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  DISABLE_AUTOUPDATER: '1',
} as const

/** `docker run` arguments for a run (unit-tested flag by flag). */
export function dockerRunArgs(runId: string, runDir: string, image = agentImage()) {
  return [
    'run',
    '--rm',
    '-i',
    '--name',
    containerName(runId),
    '--label',
    `${RUN_LABEL}=${runId}`,
    '--network',
    'none',
    '--read-only',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '--user',
    '1000:1000',
    '--pids-limit',
    '100',
    '--memory',
    '1g',
    '--memory-swap',
    '1g',
    '--cpus',
    '2',
    '--tmpfs',
    '/tmp:rw,nosuid,nodev,size=64m',
    '--tmpfs',
    '/home/agent:rw,nosuid,nodev,size=32m,uid=1000,gid=1000',
    '-v',
    `${runDir}/wiki:/wiki`,
    '-v',
    `${runDir}/sock:/run/agent`,
    ...Object.entries(CONTAINER_ENV).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
    '-w',
    '/wiki',
    image,
  ]
}

/** Docker reachable and the image present? A reason in plain words if not. */
export async function sandboxProblem(image = agentImage()): Promise<string | null> {
  try {
    await exec('docker', ['version', '--format', '{{.Server.Version}}'], { timeout: 5000 })
  } catch {
    return 'The agent sandbox couldn’t start: is Docker running?'
  }
  try {
    await exec('docker', ['image', 'inspect', image, '--format', '{{.Id}}'], { timeout: 5000 })
  } catch {
    return `The agent sandbox image is missing: run \`npm run agent:image\` (${image}).`
  }
  return null
}

export async function killContainer(runId: string) {
  await exec('docker', ['kill', containerName(runId)], { timeout: 10_000 }).catch(() => {})
}

/** Run ids of every container labelled as a run. */
export async function labelledContainers(): Promise<string[]> {
  try {
    const { stdout } = await exec('docker', ['ps', '--filter', `label=${RUN_LABEL}`, '--format', `{{.Label "${RUN_LABEL}"}}`], { timeout: 5000 })
    return stdout.split('\n').map((s) => s.trim()).filter(Boolean)
  } catch {
    return []
  }
}

const STDERR_MAX = 64 * 1024

export class DockerRunner implements AgentRunner {
  readonly name = 'sdk' as const
  constructor(readonly image = agentImage()) {}

  async *run(spec: RunSpec, signal: AbortSignal): AsyncIterable<SDKMessage> {
    const child = spawn('docker', dockerRunArgs(spec.runId, spec.runDir, this.image), { stdio: ['pipe', 'pipe', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (c: Buffer) => {
      if (stderr.length < STDERR_MAX) stderr += c.toString('utf8').slice(0, STDERR_MAX - stderr.length)
    })
    const exited = new Promise<{ code: number | null; error?: Error }>((resolve) => {
      child.on('error', (error) => resolve({ code: null, error }))
      child.on('close', (code) => resolve({ code }))
    })
    let killed = false
    const onAbort = () => {
      killed = true
      void killContainer(spec.runId)
      setTimeout(() => child.kill('SIGKILL'), 5000).unref()
    }
    signal.addEventListener('abort', onAbort, { once: true })
    child.stdin.on('error', () => {})
    child.stdin.end(JSON.stringify(spec.input))

    // AGENT_RECORD_DIR: keep the raw SDK messages (test fixtures; never on by default).
    const recordDir = process.env.AGENT_RECORD_DIR?.trim()
    const record = recordDir ? path.join(recordDir, `${spec.runId}.jsonl`) : null
    if (recordDir) mkdirSync(recordDir, { recursive: true })
    try {
      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
      for await (const line of lines) {
        if (!line.trim()) continue
        if (record) appendFileSync(record, `${line}\n`)
        let msg: SDKMessage
        try {
          msg = JSON.parse(line)
        } catch {
          console.warn(`[agent] run ${spec.runId}: skipped a line that isn't JSON`)
          continue
        }
        if (msg && typeof msg === 'object' && typeof (msg as { type?: unknown }).type === 'string') yield msg
      }
      const { code, error } = await exited
      if (signal.aborted) throw signal.reason
      if (error) throw new RunFailure('The agent sandbox couldn’t start: is Docker running?', error.message)
      if (code !== 0) {
        const last = stderr.trim().split('\n').at(-1) ?? ''
        if (code === 137 && !killed) throw new RunFailure('The agent ran out of memory.', stderr)
        if (code === 125 || /Unable to find image|No such image/i.test(stderr)) {
          throw new RunFailure(/image/i.test(stderr) ? 'The agent sandbox image is missing: run `npm run agent:image`.' : 'The agent sandbox couldn’t start: is Docker running?', stderr)
        }
        throw new RunFailure(`The agent sandbox stopped unexpectedly (exit ${code})${last ? `: ${last.slice(0, 160)}` : '.'}`, stderr)
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
      if (child.exitCode === null) {
        killed = true
        await killContainer(spec.runId)
      }
    }
  }
}
