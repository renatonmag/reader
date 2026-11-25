import { simulateReadableStream } from 'ai'
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4StreamPart,
} from '@ai-sdk/provider'

/**
 * A placeholder LanguageModel that implements the AI SDK provider spec
 * but never leaves the machine. It streams back a canned answer built
 * from the prompt so the whole pipeline (streamText -> UI message stream
 * -> useChat) is exercised exactly like a real model would.
 */
export function createStubModel(): LanguageModelV4 {
  return {
    specificationVersion: 'v4',
    provider: 'stub',
    modelId: 'stub-model',
    supportedUrls: {},

    async doGenerate(options) {
      const text = buildReply(options)
      return {
        content: [{ type: 'text', text }],
        finishReason: { unified: 'stop', raw: undefined },
        usage: usage(options, text),
        warnings: [],
      }
    },

    async doStream(options) {
      const text = buildReply(options)
      const id = 'stub-text'
      // Split into words (keeping whitespace) to mimic token streaming.
      const deltas = text.match(/\S+\s*|\s+/g) ?? [text]
      const chunks: LanguageModelV4StreamPart[] = [
        { type: 'stream-start', warnings: [] },
        { type: 'text-start', id },
        ...deltas.map((delta) => ({ type: 'text-delta' as const, id, delta })),
        { type: 'text-end', id },
        {
          type: 'finish',
          finishReason: { unified: 'stop', raw: undefined },
          usage: usage(options, text),
        },
      ]
      return {
        stream: simulateReadableStream({ chunks, initialDelayInMs: 300, chunkDelayInMs: 25 }),
      }
    },
  }
}

function promptText(options: LanguageModelV4CallOptions) {
  let system = ''
  let lastUser = ''
  let turns = 0
  for (const m of options.prompt) {
    if (m.role === 'system') system += m.content + '\n'
    if (m.role === 'user') {
      turns++
      lastUser = m.content
        .map((p) => (p.type === 'text' ? p.text : ''))
        .join(' ')
        .trim()
    }
  }
  return { system, lastUser, turns }
}

function buildReply(options: LanguageModelV4CallOptions) {
  const { system, lastUser, turns } = promptText(options)
  const excerpt = /<context>\n?([\s\S]*?)\n?<\/context>/.exec(system)?.[1]?.trim() ?? ''
  const scope = /Scope: (.*)/.exec(system.replace(/<focus>[\s\S]*?<\/focus>/, ''))?.[1] ?? 'the document'
  const focus = /<focus>\n?([\s\S]*?)\n?<\/focus>/.exec(system)?.[1]?.trim() ?? ''
  const preview = excerpt.length > 220 ? excerpt.slice(0, 220).trimEnd() + '…' : excerpt

  const lines = [
    `**Stub reply** (no LLM was called, message ${turns} in this thread).`,
    '',
    `You asked: "${lastUser}"`,
    '',
    `Scope: ${scope}.`,
  ]
  if (focus) lines.push('', `This is a branch about: "${focus.replace(/\s+/g, ' ')}"`)
  if (preview) {
    lines.push('', `The context I was given (${excerpt.length} characters) starts with:`, '', `> ${preview.replace(/\s+/g, ' ')}`)
  }
  lines.push(
    '',
    'A real model would answer here. To plug one in, return a provider model from `server/utils/llm.ts`.',
  )
  return lines.join('\n')
}

function usage(options: LanguageModelV4CallOptions, text: string) {
  const input = Math.ceil(JSON.stringify(options.prompt).length / 4)
  const output = Math.ceil(text.length / 4)
  return {
    inputTokens: { total: input, noCache: input, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: output, text: output, reasoning: undefined },
  }
}
