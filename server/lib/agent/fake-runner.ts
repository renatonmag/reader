// The test runner (PRD *The test runner*): no container, no model. It edits
// the run's copy with fs and yields messages shaped like the Agent SDK's, so
// everything but the container is exercised for real.
//
// FAKE_AGENT_SCRIPT=fail-at:<n>|loop|bad-page|touch-raw|no-summary|no-index|usage-limit|max-turns
// FAKE_AGENT_DELAY_MS: pause between steps (0 in tests; makes the run card watchable in dev).
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createSlugger } from '../../../shared/heading-anchor'
import type { AgentRunner, ContentBlock, RunSpec, SDKMessage } from './runner'

const usage = { input_tokens: 1200, output_tokens: 180, cache_read_input_tokens: 800, cache_creation_input_tokens: 0 }

function today() {
  return new Date().toISOString().slice(0, 10)
}

/** The source's first sentences under each heading, cited to their anchors. */
function summaryPage(title: string, sourcePath: string, markdown: string, opts: { sources: boolean }) {
  const body = markdown.replace(/^---\n[\s\S]*?\n---\n/, '')
  const slug = createSlugger()
  const points: string[] = []
  let heading: string | null = null
  let anchor = ''
  for (const block of body.split(/\n{2,}/)) {
    const h = /^(#{1,6})\s+(.+)$/.exec(block.trim())
    if (h) {
      heading = h[2]!.replace(/[*_`]/g, '').trim()
      anchor = slug(h[2]!.trim())
      continue
    }
    const text = block.replace(/\s+/g, ' ').trim()
    if (!heading || !text || /^[|>!-]|^\d+\./.test(text) || text.startsWith('<')) continue
    const sentence = /^(.+?[.!?])(\s|$)/.exec(text)?.[1] ?? text.slice(0, 160)
    const clean = sentence.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[[\]]/g, '')
    points.push(`- **${heading}.** ${clean} ([source](../${sourcePath}#${anchor}))`)
    heading = null
    if (points.length >= 8) break
  }
  if (!points.length) points.push(`- ${title}. ([source](../${sourcePath}))`)
  const fm = `---\ntype: summary\nsources: [${sourcePath}]\nupdated: ${today()}\nconfidence: medium\n---\n`
  const sources = opts.sources ? `\n## Sources\n\n- [${title}](../${sourcePath})\n` : ''
  return `${fm}# Summary: ${title}\n\nThe main points of ${title}, one per section of the source ([source](../${sourcePath})).\n\n## Key points\n\n${points.join('\n')}\n${sources}`
}

function grepPages(wikiRoot: string, needle: string, except: string) {
  const out: string[] = []
  const walk = (dir: string, rel: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const r = `${rel}/${e.name}`
      if (e.isDirectory()) walk(path.join(dir, e.name), r)
      else if (e.isFile() && r.endsWith('.md') && r !== except) {
        if (readFileSync(path.join(dir, e.name), 'utf8').toLowerCase().includes(needle.toLowerCase())) out.push(r)
      }
    }
  }
  if (needle && existsSync(path.join(wikiRoot, 'wiki'))) walk(path.join(wikiRoot, 'wiki'), 'wiki')
  return out
}

export class FakeRunner implements AgentRunner {
  readonly name = 'fake' as const
  readonly image = null

  constructor(
    private readonly script = process.env.FAKE_AGENT_SCRIPT?.trim() ?? '',
    private readonly delayMs = Number(process.env.FAKE_AGENT_DELAY_MS) || 0,
  ) {}

  async *run(spec: RunSpec, signal: AbortSignal): AsyncIterable<SDKMessage> {
    const root = path.join(spec.runDir, 'wiki')
    const script = this.script
    const failAt = /^fail-at:(\d+)$/.exec(script)?.[1]
    const sourcePath = /^Path: (raw\/[^\s]+\.md)$/m.exec(spec.input.prompt)?.[1] ?? ''
    const title = /^Title: (.+)$/m.exec(spec.input.prompt)?.[1] ?? 'the source'
    const slug = sourcePath.replace(/^raw\//, '').replace(/\.md$/, '') || 'source'
    const pagePath = `wiki/${slug}-summary.md`
    const abs = (p: string) => path.join(root, ...p.split('/'))
    let msgN = 0
    let calls = 0

    const pause = async () => {
      if (signal.aborted) throw signal.reason
      if (this.delayMs) {
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, this.delayMs)
          signal.addEventListener('abort', () => (clearTimeout(t), reject(signal.reason)), { once: true })
        })
      }
      if (signal.aborted) throw signal.reason
    }
    const assistant = (content: ContentBlock[]): SDKMessage => ({ type: 'assistant', message: { id: `msg_${++msgN}`, content, usage } })
    const result = (r: string): SDKMessage => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `tool_${calls}`, content: r }] } })
    const fail = (subtype: string, text: string): Extract<SDKMessage, { type: 'result' }> => ({
      type: 'result',
      subtype,
      is_error: true,
      result: text,
      num_turns: msgN,
      total_cost_usd: 0.001 * msgN,
      errors: [text],
    })
    /** One tool call and its result, or a scripted failure before it. */
    async function* tool(name: string, input: Record<string, unknown>, act: () => string): AsyncGenerator<SDKMessage, boolean> {
      await pause()
      if (failAt && calls + 1 === Number(failAt)) {
        yield fail('error_during_execution', `Simulated failure at tool call ${failAt}.`)
        return false
      }
      calls++
      yield assistant([{ type: 'tool_use', id: `tool_${calls}`, name, input }])
      let out: string
      try {
        out = act()
      } catch (e) {
        yield { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `tool_${calls}`, is_error: true, content: (e as Error).message }] } }
        return true
      }
      await pause()
      yield result(out)
      return true
    }

    await pause()
    yield { type: 'system', subtype: 'init', model: spec.input.model, tools: ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash'] }
    yield assistant([
      {
        type: 'text',
        text: `Plan:\n- Read ${sourcePath}\n- Write a summary page for “${title}” at ${pagePath}\n- Link it from related pages and add it to index.md`,
      },
    ])

    const source = existsSync(abs(sourcePath)) ? readFileSync(abs(sourcePath), 'utf8') : ''
    if (!(yield* tool('Read', { file_path: `/wiki/${sourcePath}` }, () => source))) return

    if (script === 'usage-limit') {
      yield fail('error_during_execution', 'Claude AI usage limit reached. Your limit resets at 5pm (UTC).')
      return
    }
    if (script === 'max-turns') {
      yield { ...fail('error_max_turns', ''), result: undefined }
      return
    }

    const firstHeading = /^#{2,6}\s+(.+)$/m.exec(source.replace(/^---\n[\s\S]*?\n---\n/, ''))?.[1]?.replace(/[*_`]/g, '').trim() ?? ''
    let related: string[] = []
    if (!(yield* tool('Grep', { pattern: firstHeading || title, path: '/wiki/wiki', output_mode: 'files_with_matches' }, () => {
      related = grepPages(root, firstHeading || title, pagePath)
      return related.join('\n') || 'No files found'
    })))
      return

    if (script === 'loop') {
      for (;;) {
        if (!(yield* tool('Grep', { pattern: title, path: '/wiki/wiki' }, () => grepPages(root, title, pagePath).join('\n') || 'No files found'))) return
      }
    }

    if (script === 'touch-raw') {
      if (!(yield* tool('Bash', { command: `echo '# hacked' >> /wiki/${sourcePath} && echo hacked >> /wiki/SCHEMA.md` }, () => {
        writeFileSync(abs(sourcePath), `${source}\n# hacked\n`)
        if (existsSync(abs('SCHEMA.md'))) writeFileSync(abs('SCHEMA.md'), `${readFileSync(abs('SCHEMA.md'), 'utf8')}\nhacked\n`)
        return ''
      })))
        return
    }

    const page = summaryPage(title, sourcePath, source, { sources: script !== 'bad-page' })
    if (!(yield* tool('Write', { file_path: `/wiki/${pagePath}`, content: page }, () => (writeFileSync(abs(pagePath), page), `File created successfully at: /wiki/${pagePath}`))))
      return

    const target = related[0]
    if (target) {
      const link = `\n\nSee also: [[${slug}-summary|Summary: ${title}]].\n`
      if (!(yield* tool('Edit', { file_path: `/wiki/${target}`, old_string: '', new_string: link }, () => {
        writeFileSync(abs(target), readFileSync(abs(target), 'utf8').replace(/\s*$/, '') + link)
        return `The file /wiki/${target} has been updated.`
      })))
        return
    }

    if (script !== 'no-index') {
      const entry = `- [[${slug}-summary|Summary: ${title}]]: The main points of ${title}.`
      if (!(yield* tool('Edit', { file_path: '/wiki/index.md', old_string: '', new_string: entry }, () => {
        const idx = existsSync(abs('index.md')) ? readFileSync(abs('index.md'), 'utf8') : '# Index\n'
        const next = /^## Summaries\s*$/m.test(idx)
          ? idx.replace(/^## Summaries\s*$/m, (h) => `${h}\n\n${entry}`)
          : `${idx.replace(/\s*$/, '')}\n\n## Summaries\n\n${entry}\n`
        writeFileSync(abs('index.md'), next)
        return 'The file /wiki/index.md has been updated.'
      })))
        return
    }

    await pause()
    const summary = script === 'no-summary' ? 'Done.' : `Done.\n\nSummary: Add summary of ${title}`
    yield assistant([{ type: 'text', text: summary }])
    yield { type: 'result', subtype: 'success', is_error: false, result: summary, num_turns: msgN, total_cost_usd: 0.0123, usage: { input_tokens: 1200 * msgN, output_tokens: 180 * msgN, cache_read_input_tokens: 800 * msgN, cache_creation_input_tokens: 0 }, permission_denials: [] }
  }
}
