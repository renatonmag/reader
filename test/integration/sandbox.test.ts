// F6 sandbox tests (acceptance criteria 10 and 14, and `docker kill`): the
// real llmwiki-agent container, no model. Skipped, with a warning, where
// Docker or the image isn't available (`npm run agent:image`).
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { agentImage } from '../../server/lib/agent/config'
import { DockerRunner, dockerRunArgs, labelledContainers, sandboxProblem } from '../../server/lib/agent/docker-runner'

const problem = await sandboxProblem()
if (problem) console.warn(`[sandbox tests] skipped: ${problem}`)

const tmp = mkdtempSync(path.join(os.tmpdir(), 'f6-sandbox-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

function runDir(name: string) {
  const dir = path.join(tmp, name)
  mkdirSync(path.join(dir, 'wiki', 'wiki'), { recursive: true })
  mkdirSync(path.join(dir, 'sock'), { recursive: true })
  writeFileSync(path.join(dir, 'wiki', 'index.md'), '# Index\n')
  return dir
}

describe.skipIf(!!problem)('the sandbox container', () => {
  it('blocks every escape the probe tries (criterion 10)', () => {
    const dir = runDir('probe')
    const out = execFileSync('docker', [...dockerRunArgs('sandboxprobe', dir), '--probe'], { encoding: 'utf8', input: '', timeout: 60_000 })
    const r = JSON.parse(out.trim().split('\n').at(-1)!)
    expect(r.tcpPublic).toMatch(/^blocked/)
    expect(r.tcpHost).toMatch(/^blocked/)
    expect(r.dns).toMatch(/^blocked/)
    expect(r.envSecrets).toEqual([])
    expect(r.apiKey).toBe('placeholder')
    expect(r.envKeys.filter((k: string) => /TOKEN|SECRET|DATABASE|PASSWORD/i.test(k))).toEqual([])
    // Only the container's own init env (the same placeholder env) is readable.
    expect(r.readable.filter((f: string) => f !== '/proc/1/environ')).toEqual([])
    expect(r.mounts.sort()).toEqual(['/', '/etc/hostname', '/etc/hosts', '/etc/resolv.conf', '/home/agent', '/run/agent', '/tmp', '/wiki'])
    expect(r.writable).toEqual([])
    expect(r.writableOk).toEqual(['/wiki', '/tmp', '/home/agent'])
    expect(r.uid).toBe(1000)
    expect(r.sudo).toBe('blocked')
    expect(r.capEff).toBe('0000000000000000')
    expect(r.noNewPrivs).toBe('1')
    expect(r.pids.limited).toBe(true)
    expect(r.pids.started).toBeLessThanOrEqual(100)
    expect(r.wikiFiles).toBe(2)
  })

  it('is killed on abort and leaves no container behind', async () => {
    const dir = runDir('kill')
    const runner = new DockerRunner()
    const ac = new AbortController()
    const id = 'sandboxkill1'
    const input = { prompt: 'hi', systemPrompt: 'x', model: 'claude-sonnet-5-5', limits: { turns: 1, budgetUsd: 0.01 } }
    const done = (async () => {
      try {
        for await (const _ of runner.run({ runId: id, runDir: dir, input }, ac.signal)) void _
      } catch (e) {
        return e
      }
      return null
    })()
    const until = Date.now() + 20_000
    while (!(await labelledContainers()).includes(id)) {
      if (Date.now() > until) throw new Error('container never started')
      await new Promise((r) => setTimeout(r, 100))
    }
    ac.abort(new Error('stop'))
    expect(await done).toMatchObject({ message: 'stop' })
    const gone = Date.now() + 10_000
    while ((await labelledContainers()).includes(id)) {
      if (Date.now() > gone) throw new Error('container still running')
      await new Promise((r) => setTimeout(r, 100))
    }
  })

  it('reports a missing image in plain words (criterion 14)', async () => {
    expect(await sandboxProblem('llmwiki-agent:does-not-exist')).toMatch(/image is missing: run `npm run agent:image`/)
    expect(agentImage()).toMatch(/^llmwiki-agent:\d/)
  })
})
