import { ref } from 'vue'
import { SAVE_TIMING, type SaveState } from './useTextSourceSave'

interface ErrorBody {
  data?: { error?: string; message?: string; hash?: string | null }
}

/** `fetch(…, { keepalive })` refuses bodies over 64 KB; stay under it. */
const KEEPALIVE_MAX = 60 * 1024

/**
 * Saves the body of a wiki page (`wiki/**`, `index.md`, `SCHEMA.md`) as the
 * owner types, with the same timing and states as a text source's save
 * (`useTextSourceSave`). Conflicts are found by the hash of the file the
 * editor started from.
 */
export function usePageSave(opts: {
  wikiId: string
  path: string
  initialMarkdown: string
  hash: string
  onSaved?: (markdown: string, hash: string) => void
}) {
  const state = ref<SaveState>('saved')
  const message = ref('')

  let markdown = opts.initialMarkdown
  let base = opts.hash
  let serverHash: string | null = null
  let version = 0
  let savedVersion = 0
  let inFlight: Promise<void> | null = null
  let debounce: ReturnType<typeof setTimeout> | undefined
  let maxWait: ReturnType<typeof setTimeout> | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let retryDelay = SAVE_TIMING.retryMinMs
  let stopped = false
  let reader: (() => string | null) | null = null

  const url = () => `/api/wikis/${opts.wikiId}/file`
  const dirty = () => version !== savedVersion
  const halted = () => state.value === 'conflict' || state.value === 'deleted'

  function sync() {
    const md = reader?.()
    if (typeof md === 'string' && md !== markdown) {
      markdown = md
      version++
    }
  }
  function clearTimers() {
    clearTimeout(debounce)
    clearTimeout(maxWait)
    clearTimeout(retry)
    debounce = maxWait = retry = undefined
  }
  function bump() {
    version++
    if (halted() || stopped) return
    if (state.value !== 'blocked' && state.value !== 'retrying') state.value = 'pending'
    clearTimeout(debounce)
    debounce = setTimeout(fire, SAVE_TIMING.debounceMs)
    maxWait ??= setTimeout(fire, SAVE_TIMING.maxWaitMs)
  }
  function fire() {
    clearTimers()
    if (inFlight || stopped) return
    void send()
  }
  function retryIn(ms: number) {
    clearTimeout(retry)
    retry = setTimeout(fire, ms)
  }
  function backoff() {
    state.value = 'retrying'
    retryIn(retryDelay)
    retryDelay = Math.min(retryDelay * 2, SAVE_TIMING.retryMaxMs)
  }

  async function send(): Promise<void> {
    sync()
    if (!dirty() || halted()) {
      if (!dirty() && !halted() && state.value !== 'too_large' && state.value !== 'error') state.value = 'saved'
      return
    }
    const v = version
    const body = { path: opts.path, markdown, base }
    if (state.value !== 'blocked') state.value = 'saving'
    inFlight = (async () => {
      let res: Response
      try {
        res = await fetch(url(), { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      } catch {
        message.value = 'Couldn’t reach the server.'
        backoff()
        return
      }
      if (res.ok) {
        const r = (await res.json()) as { hash: string }
        base = r.hash
        if (v > savedVersion) savedVersion = v
        retryDelay = SAVE_TIMING.retryMinMs
        message.value = ''
        state.value = dirty() ? 'pending' : 'saved'
        opts.onSaved?.(body.markdown, r.hash)
        return
      }
      const err = ((await res.json().catch(() => null)) as ErrorBody | null)?.data
      const code = err?.error ?? ''
      message.value = err?.message ?? 'Couldn’t save.'
      if (res.status === 409 && code === 'conflict') {
        serverHash = err?.hash ?? null
        state.value = 'conflict'
      } else if (res.status === 409 && code === 'run_active') {
        state.value = 'blocked'
        retryIn(SAVE_TIMING.blockedRetryMs)
      } else if (res.status === 413) {
        state.value = 'too_large'
      } else if (res.status === 404) {
        state.value = 'deleted'
      } else if (res.status === 409 || res.status === 504 || res.status >= 500) {
        backoff()
      } else {
        state.value = 'error'
      }
    })()
    try {
      await inFlight
    } finally {
      inFlight = null
    }
    const now = state.value as SaveState
    if (dirty() && (now === 'pending' || now === 'saving') && !stopped) fire()
  }

  return {
    state,
    message,
    dirty,
    current: () => {
      sync()
      return markdown
    },
    change(md: string) {
      if (md === markdown) return
      markdown = md
      bump()
    },
    edit(read: () => string | null) {
      reader = read
      bump()
    },
    /** The editor is going away (raw markdown view): take its text now and stop reading it. */
    detach() {
      sync()
      reader = null
    },
    async flush() {
      sync()
      clearTimers()
      while (inFlight) await inFlight
      if (dirty() && !halted() && state.value !== 'too_large') await send()
      while (inFlight) await inFlight
    },
    flushOnUnload() {
      sync()
      if (!dirty() || halted()) return
      const body = JSON.stringify({ path: opts.path, markdown, base })
      if (body.length > KEEPALIVE_MAX) return
      void fetch(url(), { method: 'PUT', headers: { 'content-type': 'application/json' }, body, keepalive: true }).catch(() => {})
    },
    retryNow() {
      retryDelay = SAVE_TIMING.retryMinMs
      if (state.value === 'too_large' || state.value === 'error') state.value = 'pending'
      fire()
    },
    /** Conflict: save this tab's text over the newer file. */
    overwrite() {
      if (state.value !== 'conflict') return
      if (serverHash) base = serverHash
      state.value = 'pending'
      savedVersion = -1
      fire()
    },
    stop() {
      sync()
      stopped = true
      reader = null
      clearTimers()
    },
  }
}

export type PageSaver = ReturnType<typeof usePageSave>
