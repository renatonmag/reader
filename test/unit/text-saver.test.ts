// F5: the editor's save loop (app/composables/useTextSourceSave.ts) with fake
// timers and a fake fetch: 400 ms debounce, 2 s max wait, one save in flight,
// flush, backoff on busy, stop on conflict, retry while an agent run is active.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SourceSummary } from '../../shared/types'
import { SAVE_TIMING, useTextSourceSave } from '../../app/composables/useTextSourceSave'

const source: SourceSummary = {
  id: 'aaaaaaaaaaaa', kind: 'text', path: 'raw/text-2026-11-26.md', title: 'Untitled', url: null, canonicalUrl: null, siteName: null,
  wordCount: 0, imageCount: 0, original: null, pageCount: null, snapshotOf: null, createdAt: '2026-11-26T00:00:00Z',
  updatedAt: null, revision: 1, instruction: null,
}

type Reply = { status: number; body: unknown }
let replies: Reply[] = []
let calls: { markdown: string; revision: number }[] = []
let pending: (() => void)[] = []
/** When true, each fetch waits until `release()`. */
let hold = false

function ok(revision: number, words = 1): Reply {
  return { status: 200, body: { revision, title: 'T', wordCount: words, savedAt: '', frontMatter: '' } }
}

beforeEach(() => {
  vi.useFakeTimers()
  replies = []
  calls = []
  pending = []
  hold = false
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    calls.push(body)
    if (hold) await new Promise<void>((r) => pending.push(r))
    const reply = replies.shift() ?? ok(body.revision + 1)
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { 'content-type': 'application/json' } })
  }))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const make = () => useTextSourceSave({ wikiId: 'w', source, initialMarkdown: '#\n' })
const settle = () => vi.advanceTimersByTimeAsync(0)

describe('save loop', () => {
  it('saves 400 ms after the last change', async () => {
    const s = make()
    s.change('a')
    await vi.advanceTimersByTimeAsync(SAVE_TIMING.debounceMs - 1)
    s.change('ab')
    await vi.advanceTimersByTimeAsync(SAVE_TIMING.debounceMs - 1)
    expect(calls).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(calls.map((c) => c.markdown)).toEqual(['ab'])
    expect(s.state.value).toBe('saved')
  })

  it('saves at least every 2 s during continuous typing', async () => {
    const s = make()
    for (let t = 0; t < 2100; t += 100) {
      s.change(`x${t}`)
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(calls.length).toBeGreaterThanOrEqual(1)
  })

  it('keeps one save in flight and sends edits made during it right after', async () => {
    const s = make()
    hold = true
    s.change('one')
    await vi.advanceTimersByTimeAsync(SAVE_TIMING.debounceMs)
    s.change('two')
    await vi.advanceTimersByTimeAsync(SAVE_TIMING.maxWaitMs)
    expect(calls).toHaveLength(1)
    hold = false
    pending.forEach((r) => r())
    await settle()
    await settle()
    expect(calls.map((c) => c.markdown)).toEqual(['one', 'two'])
    expect(calls[1]!.revision).toBe(2)
  })

  it('reads the editor on flush, even before its debounced change event', async () => {
    const s = make()
    let text = 'typed'
    s.edit(() => text)
    text = 'typed more'
    await s.flush()
    expect(calls.map((c) => c.markdown)).toEqual(['typed more'])
    expect(s.dirty()).toBe(false)
  })

  it('backs off on 409 busy and keeps the latest text', async () => {
    const s = make()
    replies = [{ status: 409, body: { data: { error: 'busy', message: 'busy' } } }]
    s.change('a')
    await vi.advanceTimersByTimeAsync(SAVE_TIMING.debounceMs)
    expect(s.state.value).toBe('retrying')
    s.change('ab')
    await vi.advanceTimersByTimeAsync(SAVE_TIMING.retryMinMs)
    expect(calls.map((c) => c.markdown)).toEqual(['a', 'ab'])
    expect(s.state.value).toBe('saved')
  })

  it('stops on a conflict until Overwrite, which saves at the server’s revision', async () => {
    const s = make()
    replies = [{ status: 409, body: { data: { error: 'conflict', message: 'x', revision: 7 } } }]
    s.change('mine')
    await vi.advanceTimersByTimeAsync(SAVE_TIMING.debounceMs)
    expect(s.state.value).toBe('conflict')
    s.change('mine 2')
    await vi.advanceTimersByTimeAsync(SAVE_TIMING.maxWaitMs * 2)
    expect(calls).toHaveLength(1)
    s.overwrite()
    await settle()
    expect(calls[1]).toMatchObject({ markdown: 'mine 2', revision: 7 })
    expect(s.state.value).toBe('saved')
  })

  it('waits for an agent run, retrying every 5 s', async () => {
    const s = make()
    replies = [{ status: 409, body: { data: { error: 'run_active', message: 'agent' } } }, { status: 409, body: { data: { error: 'run_active', message: 'agent' } } }]
    s.change('a')
    await vi.advanceTimersByTimeAsync(SAVE_TIMING.debounceMs)
    expect(s.state.value).toBe('blocked')
    await vi.advanceTimersByTimeAsync(SAVE_TIMING.blockedRetryMs)
    expect(s.state.value).toBe('blocked')
    await vi.advanceTimersByTimeAsync(SAVE_TIMING.blockedRetryMs)
    expect(calls).toHaveLength(3)
    expect(s.state.value).toBe('saved')
  })

  it('reports an empty, untitled page only when nothing is pending', async () => {
    const s = make()
    expect(s.isEmpty()).toBe(true)
    s.change('# Title\n')
    expect(s.isEmpty()).toBe(false)
  })
})
