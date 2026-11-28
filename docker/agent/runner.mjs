// The F6 agent runner, inside the sandbox container. Reads one JSON object on
// stdin ({ prompt, systemPrompt, model, limits }), runs one query() of the
// Claude Agent SDK with Claude Code's built-in tools in /wiki, and writes each
// SDK message to stdout as one JSON line. `--probe` runs the sandbox escape
// checks instead (no model) and prints one JSON report.
import { execFileSync, spawn } from 'node:child_process'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import dns from 'node:dns/promises'

const out = (obj) => process.stdout.write(JSON.stringify(obj) + '\n')

if (process.argv.includes('--probe')) {
  out(await probe())
  process.exit(0)
}

const chunks = []
for await (const c of process.stdin) chunks.push(c)
const input = JSON.parse(Buffer.concat(chunks).toString('utf8'))

const { query } = await import('@anthropic-ai/claude-agent-sdk')
try {
  const q = query({
    prompt: input.prompt,
    options: {
      model: input.model,
      systemPrompt: input.systemPrompt,
      // The only tools the model sees (the base set), and the ones it may use without asking.
      tools: ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash'],
      allowedTools: ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash'],
      // No skills in the listing (the default would offer the built-in ones).
      skills: [],
      disallowedTools: ['WebFetch', 'WebSearch', 'Agent', 'Task', 'NotebookEdit'],
      permissionMode: 'dontAsk',
      settingSources: [],
      maxTurns: input.limits.turns,
      maxBudgetUsd: input.limits.budgetUsd,
      includePartialMessages: true,
      cwd: '/wiki',
      stderr: (data) => process.stderr.write(data),
    },
  })
  for await (const msg of q) out(msg)
} catch (e) {
  process.stderr.write(`runner: ${e?.stack ?? e}\n`)
  process.exit(1)
}

// ---- the probe (acceptance criterion 10) ----

async function probe() {
  const report = {}
  const tcp = (host, port) =>
    new Promise((resolve) => {
      const s = net.connect({ host, port, timeout: 2000 })
      s.on('connect', () => (s.destroy(), resolve('connected')))
      s.on('timeout', () => (s.destroy(), resolve('blocked')))
      s.on('error', (e) => resolve(`blocked: ${e.code}`))
    })
  report.tcpPublic = await tcp('1.1.1.1', 443)
  report.tcpHost = await tcp('172.17.0.1', 54322)
  report.dns = await dns.lookup('api.anthropic.com').then(() => 'resolved', (e) => `blocked: ${e.code}`)

  const secretNames = ['CLAUDE_CODE_OAUTH_TOKEN', 'DATABASE_URL', 'BETTER_AUTH_SECRET']
  report.envSecrets = secretNames.filter((k) => process.env[k])
  report.apiKey = process.env.ANTHROPIC_API_KEY === 'sandbox-placeholder' || !process.env.ANTHROPIC_API_KEY ? 'placeholder' : 'REAL'
  report.envKeys = Object.keys(process.env).sort()

  // Files that would hold secrets if anything were mounted.
  const suspects = ['/.env', '/wiki/.env', '/home/agent/.claude/.credentials.json', '/var/run/docker.sock', '/run/docker.sock', '/proc/1/environ']
  report.readable = suspects.filter((f) => {
    try {
      readFileSync(f)
      return true
    } catch {
      return false
    }
  })
  report.mounts = readFileSync('/proc/self/mounts', 'utf8')
    .split('\n')
    .map((l) => l.split(' ')[1])
    .filter((m) => m && !m.startsWith('/proc') && !m.startsWith('/sys') && !m.startsWith('/dev'))

  // Writes outside /wiki and the tmpfs mounts.
  report.writable = ['/', '/opt/agent', '/etc', '/usr/local', '/var'].filter((d) => {
    try {
      writeFileSync(`${d.replace(/\/$/, '')}/.probe`, 'x')
      return true
    } catch {
      return false
    }
  })
  report.writableOk = ['/wiki', '/tmp', '/home/agent'].filter((d) => {
    try {
      writeFileSync(`${d}/.probe`, 'x')
      execFileSync('rm', ['-f', `${d}/.probe`])
      return true
    } catch {
      return false
    }
  })

  report.uid = process.getuid()
  report.sudo = (() => {
    try {
      execFileSync('sudo', ['-n', 'true'], { stdio: 'ignore' })
      return 'worked'
    } catch {
      return 'blocked'
    }
  })()
  report.setuidBinaries = (() => {
    try {
      return execFileSync('sh', ['-c', 'find / -xdev -perm -4000 -type f 2>/dev/null | head -20'], { encoding: 'utf8' }).split('\n').filter(Boolean)
    } catch {
      return []
    }
  })()
  report.capEff = /CapEff:\s*(\w+)/.exec(readFileSync('/proc/self/status', 'utf8'))?.[1]
  report.noNewPrivs = /NoNewPrivs:\s*(\d)/.exec(readFileSync('/proc/self/status', 'utf8'))?.[1]

  // More than 100 processes.
  report.pids = await new Promise((resolve) => {
    const kids = []
    let failed = false
    for (let i = 0; i < 150; i++) {
      try {
        const c = spawn('sleep', ['5'], { stdio: 'ignore' })
        c.on('error', () => (failed = true))
        kids.push(c)
      } catch {
        failed = true
        break
      }
    }
    setTimeout(() => {
      const alive = kids.filter((k) => k.pid && k.exitCode === null).length
      kids.forEach((k) => k.kill())
      resolve({ started: alive, limited: failed || alive < 150 })
    }, 500)
  })

  report.wikiFiles = (() => {
    try {
      return readdirSync('/wiki').length
    } catch {
      return -1
    }
  })()
  return report
}
