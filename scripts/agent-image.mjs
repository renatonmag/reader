// `npm run agent:image`: builds the F6 agent sandbox image, tagged with the SDK
// version docker/agent/package.json pins (the worker checks it at boot).
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const pkg = JSON.parse(readFileSync('docker/agent/package.json', 'utf8'))
const version = pkg.dependencies['@anthropic-ai/claude-agent-sdk'].replace(/^[^\d]*/, '')
const tag = process.env.AGENT_IMAGE || `llmwiki-agent:${version}`
console.log(`Building ${tag}…`)
execFileSync('docker', ['build', '-t', tag, 'docker/agent'], { stdio: 'inherit' })
console.log(`Built ${tag}.`)
