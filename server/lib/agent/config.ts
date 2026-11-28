// F6 configuration from the environment. Plain Node (no Nitro auto-imports):
// `npm run agent:worker` uses this too.
import { readFileSync } from 'node:fs'
import path from 'node:path'

export type AgentRuntime = 'sdk' | 'fake'
export type WorkerMode = 'inline' | 'separate' | 'off'

export const DEFAULT_MODEL = 'claude-sonnet-5-5'

/** Where run workspaces live: `AGENT_RUN_DIR`, or `./data/agent-runs`. */
export function agentRunRoot() {
  return path.resolve(process.env.AGENT_RUN_DIR?.trim() || 'data/agent-runs')
}

export function agentModel() {
  return process.env.AGENT_MODEL?.trim() || DEFAULT_MODEL
}

export function workerMode(): WorkerMode {
  const v = process.env.AGENT_WORKER?.trim()
  return v === 'separate' || v === 'off' ? v : 'inline'
}

export interface Credentials {
  kind: 'subscription' | 'api_key'
  value: string
}

/** The subscription token from `claude setup-token`, else an API key, else null. Held by the model proxy only. */
export function credentials(): Credentials | null {
  const token = process.env.CLAUDE_CODE_OAUTH_TOKEN?.trim()
  if (token) return { kind: 'subscription', value: token }
  const key = process.env.ANTHROPIC_API_KEY?.trim()
  if (key) return { kind: 'api_key', value: key }
  return null
}

/** The SDK version the image pins (docker/agent/package.json). */
export function sdkVersion(): string {
  const file = path.resolve(process.env.AGENT_IMAGE_DIR?.trim() || 'docker/agent', 'package.json')
  try {
    const pkg = JSON.parse(readFileSync(file, 'utf8')) as { dependencies?: Record<string, string> }
    return pkg.dependencies?.['@anthropic-ai/claude-agent-sdk']?.replace(/^[^\d]*/, '') || 'unknown'
  } catch {
    return 'unknown'
  }
}

/** `llmwiki-agent:<sdk version>`, or `AGENT_IMAGE`. */
export function agentImage() {
  return process.env.AGENT_IMAGE?.trim() || `llmwiki-agent:${sdkVersion()}`
}

/**
 * `AGENT_RUNTIME`, else `sdk` when credentials are set, else `fake`. Tests
 * always run `fake` (vitest sets NODE_ENV=test).
 */
export function agentRuntime(): AgentRuntime {
  const v = process.env.AGENT_RUNTIME?.trim()
  if (v === 'sdk' || v === 'fake') return v
  if (process.env.NODE_ENV === 'test') return 'fake'
  return credentials() ? 'sdk' : 'fake'
}

/** Where the model proxy sends requests. Tests point it at a local fake. */
export function upstream(): { url: string; socketPath?: string } {
  return {
    url: process.env.AGENT_UPSTREAM_URL?.trim() || 'https://api.anthropic.com',
    socketPath: process.env.AGENT_UPSTREAM_SOCKET?.trim() || undefined,
  }
}
