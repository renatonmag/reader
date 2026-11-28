import { ref } from 'vue'
import type { SourceSummary, TextSaveResult } from '~~/shared/types'

/** Where a text source's saving stands (F5). */
export type SaveState =
  | 'saved'
  /** Edits not sent yet (waiting out the 400 ms debounce). */
  | 'pending'
  | 'saving'
  /** `409 busy`, a timeout or the network: retrying with backoff. */
  | 'retrying'
  /** An agent run holds the wiki: read-only, retrying every 5 s. */
  | 'blocked'
  /** The file moved on in another tab: Reload or Overwrite. */
  | 'conflict'
  | 'too_large'
  | 'deleted'
  | 'error'

/** The save loop's timing (F5 *Saving*). */
export const SAVE_TIMING = { debounceMs: 400, maxWaitMs: 2000, retryMinMs: 1000, retryMaxMs: 30_000, blockedRetryMs: 5000 }

/** `fetch(…, { keepalive })` refuses bodies over 64 KB; stay under it. */
const KEEPALIVE_MAX = 60 * 1024

interface ErrorBody {
  data?: { error?: string; message?: string; revision?: number }
}

/**
 * Saves one pasted-text source as the owner types (F5): the whole body,
 * 400 ms after the last change and at least every 2 s while typing, one save
 * at a time, retrying when the wiki is busy. Nothing is kept anywhere but the
 * file: what isn't saved yet lives here until it is.
 */
export function useTextSourceSave(opts: {
  wikiId: string
  source: SourceSummary
  initialMarkdown: string
  onSaved?: (result: TextSaveResult, markdown: string) => void
}) {
  const state = ref<SaveState>('saved')
  const message = ref('')
  const wordCount = ref(opts.source.wordCount)
  const title = ref(opts.source.title)
  const sameAs = ref<TextSaveResult['sameAs'] | null>(null)
  const instructionRef = ref(opts.source.instruction ?? '')

  let markdown = opts.initialMarkdown
  let instruction = opts.source.instruction ?? ''
  let revision = opts.source.revision
  /** Revision the server reported on a conflict, for Overwrite. */
  let serverRevision: number | null = null
  let version = 0
  let savedVersion = 0
  let inFlight: Promise<void> | null = null
  let debounce: ReturnType<typeof setTimeout> | undefined
  let maxWait: ReturnType<typeof setTimeout> | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let retryDelay = SAVE_TIMING.retryMinMs
  let stopped = false
  /** Reads the editor's markdown on demand (the editor signals edits at once; serializing waits until a save). */
  let reader: (() => string | null) | null = null

  /** Takes the editor's current text, if it can still be read. */
  function sync() {
    const md = reader?.()
    if (typeof md === 'string' && md !== markdown) {
      markdown = md
      version++
    }
  }

  const url = () => `/api/wikis/${opts.wikiId}/sources/${opts.source.id}/text`
  const dirty = () => version !== savedVersion
  const halted = () => state.value === 'conflict' || state.value === 'deleted'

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
    if (inFlight || stopped) return // the in-flight save sends the rest when it returns
    void send()
  }

  function retryIn(ms: number) {
    clearTimeout(retry)
    retry = setTimeout(fire, ms)
  }

  async function send(): Promise<void> {
    sync()
    if (!dirty() || halted()) {
      if (!dirty() && !halted() && state.value !== 'too_large' && state.value !== 'error') state.value = 'saved'
      return
    }
    const v = version
    const body = { markdown, instruction, revision }
    if (state.value !== 'blocked') state.value = 'saving' // in flight (a retry too)
    inFlight = (async () => {
      let res: Response
      try {
        res = await fetch(url(), { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      } catch {
        state.value = 'retrying'
        message.value = 'Couldn’t reach the server.'
        retryIn(retryDelay)
        retryDelay = Math.min(retryDelay * 2, SAVE_TIMING.retryMaxMs)
        return
      }
      if (res.ok) {
        const r = (await res.json()) as TextSaveResult
        revision = r.revision
        if (v > savedVersion) savedVersion = v
        wordCount.value = r.wordCount
        title.value = r.title
        sameAs.value = r.sameAs ?? null
        retryDelay = SAVE_TIMING.retryMinMs
        message.value = ''
        state.value = dirty() ? 'pending' : 'saved'
        opts.onSaved?.(r, body.markdown)
        return
      }
      const err = ((await res.json().catch(() => null)) as ErrorBody | null)?.data
      const code = err?.error ?? ''
      message.value = err?.message ?? 'Couldn’t save.'
      if (res.status === 409 && code === 'conflict') {
        serverRevision = err?.revision ?? null
        state.value = 'conflict'
      } else if (res.status === 409 && code === 'run_active') {
        state.value = 'blocked'
        retryIn(SAVE_TIMING.blockedRetryMs)
      } else if (res.status === 413) {
        state.value = 'too_large'
      } else if (res.status === 404) {
        state.value = 'deleted'
      } else if (res.status === 409 || res.status === 504 || res.status >= 500) {
        state.value = 'retrying'
        retryIn(retryDelay)
        retryDelay = Math.min(retryDelay * 2, SAVE_TIMING.retryMaxMs)
      } else {
        state.value = 'error'
      }
    })()
    try {
      await inFlight
    } finally {
      inFlight = null
    }
    // Edits made during the save go out right away.
    const now = state.value as SaveState // changed by the save above
    if (dirty() && (now === 'pending' || now === 'saving') && !stopped) fire()
  }

  return {
    state,
    message,
    wordCount,
    title,
    sameAs,
    instruction: instructionRef,
    /** Unsaved changes? */
    dirty,
    /** The text as the editor has it now (saved or not). */
    current: () => {
      sync()
      return markdown
    },
    change(md: string) {
      if (md === markdown) return
      markdown = md
      bump()
    },
    /** The editor changed: start the timers now, and read its text when the save goes out. */
    edit(read: () => string | null) {
      reader = read
      bump()
    },
    /** The editor is going away (raw markdown view): take its text now and stop reading it. */
    detach() {
      sync()
      reader = null
    },
    setInstruction(s: string) {
      instructionRef.value = s
      if (s === instruction) return
      instruction = s
      bump()
    },
    /** Sends what's pending now and waits for it (file switch, route change, tab hidden). */
    async flush() {
      sync()
      clearTimers()
      while (inFlight) await inFlight
      if (dirty() && !halted() && state.value !== 'too_large') await send()
      while (inFlight) await inFlight
    },
    /** Last chance on `beforeunload`: a keepalive request that outlives the page. */
    flushOnUnload() {
      sync()
      if (!dirty() || halted()) return
      const body = JSON.stringify({ markdown, instruction, revision })
      if (body.length > KEEPALIVE_MAX) return
      void fetch(url(), { method: 'PUT', headers: { 'content-type': 'application/json' }, body, keepalive: true }).catch(() => {})
    },
    /** Retry now (the bar's **Retry**). */
    retryNow() {
      retryDelay = SAVE_TIMING.retryMinMs
      if (state.value === 'too_large' || state.value === 'error') state.value = 'pending'
      fire()
    },
    /** Conflict: save this tab's text over the other one. */
    overwrite() {
      if (state.value !== 'conflict') return
      if (serverRevision) revision = serverRevision
      state.value = 'pending'
      savedVersion = -1
      fire()
    },
    /** An empty, untitled page the owner can leave without a trace. */
    isEmpty: () => !dirty() && wordCount.value === 0 && title.value === 'Untitled',
    stop() {
      sync()
      stopped = true
      reader = null
      clearTimers()
    },
  }
}

export type TextSourceSaver = ReturnType<typeof useTextSourceSave>
