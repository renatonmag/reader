// From the SDK's messages to the run's own events (PRD *Events*). Pure,
// apart from the clock: `MessageMapper` keeps the counters for one run.
import type { AgentRunEventData, AgentRunEventType, RunTokens } from '../../../shared/types'
import type { ContentBlock, SDKMessage, Usage } from './runner'

export type RunEventInput = { [K in AgentRunEventType]: { type: K; data: AgentRunEventData[K] } }[AgentRunEventType]

/** `/wiki/raw/x.md` or `raw/x.md` → `raw/x.md`; other absolute paths as given. */
export function wikiPath(p: unknown): string {
  if (typeof p !== 'string') return ''
  const s = p.trim()
  if (s === '/wiki') return '.'
  if (s.startsWith('/wiki/')) return s.slice(6)
  return s.replace(/^\.\//, '')
}

const clip = (s: string, n = 80) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/** A short line for a tool call: *Reading raw/x.md*, *Running `rg -l attention`*. */
export function toolLabel(name: string, input: Record<string, unknown>): string {
  const file = wikiPath(input.file_path ?? input.path)
  switch (name) {
    case 'Read':
      return `Reading ${file || 'a file'}`
    case 'Write':
      return `Writing ${file || 'a file'}`
    case 'Edit':
    case 'MultiEdit':
      return `Editing ${file || 'a file'}`
    case 'Glob':
      return `Listing ${clip(String(input.pattern ?? '*'))}`
    case 'Grep':
      return `Searching for ${clip(String(input.pattern ?? ''), 60)}${file && file !== '.' ? ` in ${file}` : ''}`
    case 'Bash':
      return `Running \`${clip(String(input.command ?? '').replace(/\s+/g, ' ').replaceAll('/wiki/', ''), 70)}\``
    case 'TodoWrite':
      return 'Updating its plan'
    default:
      return `Using ${name}`
  }
}

const toolError = (content: unknown): string => {
  if (typeof content === 'string') return clip(content, 200)
  if (Array.isArray(content)) {
    const t = content.map((c) => (c && typeof c === 'object' && 'text' in c ? String((c as { text: unknown }).text) : '')).join(' ')
    return clip(t, 200)
  }
  return 'The tool failed.'
}

export interface MapperState {
  toolCalls: number
  turns: number
  tokens: RunTokens
  /** The text of the last assistant message (for the `Summary:` line). */
  lastText: string
  result: Extract<SDKMessage, { type: 'result' }> | null
}

/**
 * Maps one run's messages. Text deltas (`stream_event`) are used when the
 * runner sends them; otherwise the text blocks of assistant messages are.
 * Text is buffered: call `flushText()` on a timer to coalesce it.
 */
export class MessageMapper {
  state: MapperState = { toolCalls: 0, turns: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, lastText: '', result: null }
  private sawDeltas = false
  private text = ''
  private seenUsage = new Set<string>()
  private currentText = ''

  /** Called with each tool call before it's counted; return false to refuse it (the tool-call cap). */
  constructor(private readonly onToolCall: (count: number) => boolean = () => true) {}

  flushText(): RunEventInput[] {
    if (!this.text.trim()) {
      this.text = ''
      return []
    }
    const t = this.text
    this.text = ''
    return [{ type: 'text', data: { text: t } }]
  }

  private addUsage(id: string | undefined, u: Usage | undefined) {
    if (!u) return
    if (id) {
      if (this.seenUsage.has(id)) return
      this.seenUsage.add(id)
    }
    const t = this.state.tokens
    t.input += u.input_tokens ?? 0
    t.output += u.output_tokens ?? 0
    t.cacheRead += u.cache_read_input_tokens ?? 0
    t.cacheWrite += u.cache_creation_input_tokens ?? 0
  }

  private usageEvent(): RunEventInput {
    const t = this.state.tokens
    return { type: 'usage', data: { input: t.input, output: t.output, cacheRead: t.cacheRead, cacheWrite: t.cacheWrite, toolCalls: this.state.toolCalls } }
  }

  /** Events for one message. `toolResults` lists the tool_use ids whose results arrived. */
  map(msg: SDKMessage): { events: RunEventInput[]; toolResults: string[]; capHit: boolean } {
    const events: RunEventInput[] = []
    const toolResults: string[] = []
    let capHit = false
    switch (msg.type) {
      case 'stream_event': {
        const d = msg.event?.delta
        if (msg.event?.type === 'content_block_delta' && d?.type === 'text_delta' && d.text) {
          this.sawDeltas = true
          this.text += d.text
        }
        break
      }
      case 'assistant': {
        if (msg.parent_tool_use_id) break
        const id = msg.message.id
        const blocks = msg.message.content ?? []
        const texts = blocks.filter((b): b is { type: 'text'; text: string } => b.type === 'text' && typeof (b as { text?: unknown }).text === 'string')
        if (texts.length) {
          const t = texts.map((b) => b.text).join('')
          // A new message starts a new "last text"; the SDK may split one message into several.
          this.currentText = id && this.lastId === id ? this.currentText + t : t
          this.state.lastText = this.currentText
          if (!this.sawDeltas) this.text += (this.text && !this.text.endsWith('\n') ? '\n\n' : '') + t
        }
        if (id !== this.lastId) this.state.turns++
        this.lastId = id
        const calls = blocks.filter((b): b is Extract<ContentBlock, { type: 'tool_use' }> => b.type === 'tool_use')
        if (calls.length) events.push(...this.flushText())
        for (const c of calls) {
          if (!this.onToolCall(this.state.toolCalls + 1)) {
            capHit = true
            break
          }
          this.state.toolCalls++
          events.push({ type: 'tool.call', data: { id: c.id, tool: c.name, label: toolLabel(c.name, c.input ?? {}) } })
        }
        this.addUsage(id, msg.message.usage)
        if (msg.message.usage || calls.length) events.push(this.usageEvent())
        break
      }
      case 'user': {
        if (msg.parent_tool_use_id) break
        const content = msg.message.content
        if (!Array.isArray(content)) break
        for (const b of content) {
          if (b.type !== 'tool_result') continue
          const r = b as Extract<ContentBlock, { type: 'tool_result' }>
          toolResults.push(r.tool_use_id)
          events.push({ type: 'tool.result', data: r.is_error ? { id: r.tool_use_id, ok: false, error: toolError(r.content) } : { id: r.tool_use_id, ok: true } })
        }
        break
      }
      case 'result': {
        events.push(...this.flushText())
        this.state.result = msg
        if (msg.num_turns) this.state.turns = msg.num_turns
        if (msg.usage) {
          const u = msg.usage
          this.state.tokens = {
            input: u.input_tokens ?? this.state.tokens.input,
            output: u.output_tokens ?? this.state.tokens.output,
            cacheRead: u.cache_read_input_tokens ?? this.state.tokens.cacheRead,
            cacheWrite: u.cache_creation_input_tokens ?? this.state.tokens.cacheWrite,
          }
        }
        if (msg.subtype === 'success' && typeof msg.result === 'string' && msg.result.trim()) this.state.lastText = msg.result
        events.push(this.usageEvent())
        break
      }
    }
    return { events, toolResults, capHit }
  }

  private lastId: string | undefined
}

/** A failed SDK result, in plain words. */
export function resultReason(r: Extract<SDKMessage, { type: 'result' }>, lim: { turns: number; budgetUsd: number }): string {
  const text = [r.result, ...(r.errors ?? [])].filter(Boolean).join(' ')
  const usage = /usage limit|rate limit|limit reached|429/i.test(text)
  if (usage) {
    const reset = /reset[s]?\s*(?:at|in)?\s*([^.\n]+)/i.exec(text)?.[1]?.trim()
    return `Claude usage limit reached; try again${reset ? ` after ${reset}` : ' later'}.`
  }
  switch (r.subtype) {
    case 'error_max_turns':
      return `The run hit its limit of ${lim.turns} turns before finishing.`
    case 'error_max_budget_usd':
      return `The run hit its estimated cost limit of $${lim.budgetUsd.toFixed(2)} before finishing.`
    case 'success':
      return r.is_error ? `The agent stopped with an error${text ? `: ${clip(text, 160)}` : '.'}` : ''
    default:
      return `The agent stopped with an error${text ? `: ${clip(text, 160)}` : '.'}`
  }
}
