import type { AgentRun, AgentRunEvent, AgentRunEventData, RunFile, RunWarning } from '~~/shared/types'

export interface RunStep {
  id: string
  tool: string
  label: string
  state: 'running' | 'ok' | 'error'
  error?: string
}

export type RunEnded = AgentRunEventData['run.ended']

/** Listeners for each event as it arrives (the draft preview's refresh, the workspace's end-of-run reload). */
type Listener = (e: AgentRunEvent) => void

/**
 * One agent run (F6): its stored events, then the live stream (resumed from
 * the last event seen, so a reload shows every event once), and the state the
 * run card shows, derived from the events.
 */
export function useAgentRun(wikiId: Ref<string | null | undefined>, runId: Ref<string | null | undefined>) {
  const run = ref<AgentRun | null>(null)
  const events = ref<AgentRunEvent[]>([])
  const error = ref('')
  const listeners = new Set<Listener>()
  let source: EventSource | null = null
  let lastSeq = 0
  let token = 0

  function close() {
    source?.close()
    source = null
  }

  function push(e: AgentRunEvent) {
    if (e.seq <= lastSeq) return
    lastSeq = e.seq
    events.value.push(e)
    if (e.type === 'run.status' && run.value) run.value = { ...run.value, status: e.data.status }
    for (const l of listeners) l(e)
  }

  async function refreshRun() {
    if (!wikiId.value || !run.value) return
    const res = await $fetch<{ run: AgentRun }>(`/api/wikis/${wikiId.value}/runs/${run.value.id}`).catch(() => null)
    if (res) run.value = res.run
  }

  function open(w: string, id: string, my: number) {
    close()
    const es = new EventSource(`/api/wikis/${w}/runs/${id}/events?after=${lastSeq}`)
    source = es
    const types: AgentRunEvent['type'][] = ['run.status', 'text', 'tool.call', 'tool.result', 'page.written', 'run.note', 'run.warning', 'usage', 'run.ended']
    for (const t of types) {
      es.addEventListener(t, (m) => {
        if (my !== token) return
        const msg = m as MessageEvent<string>
        push({ seq: Number(msg.lastEventId), at: new Date().toISOString(), type: t, data: JSON.parse(msg.data) } as AgentRunEvent)
        if (t === 'run.ended') {
          close()
          void refreshRun()
        }
      })
    }
    es.onerror = () => {
      // The browser reconnects with Last-Event-ID; once the run is over the server ends the stream.
      if (ended.value) close()
    }
  }

  async function load() {
    const my = ++token
    close()
    events.value = []
    lastSeq = 0
    error.value = ''
    run.value = null
    const w = wikiId.value
    const id = runId.value
    if (!w || !id) return
    try {
      const res = await $fetch<{ run: AgentRun; events: AgentRunEvent[] }>(`/api/wikis/${w}/runs/${id}`)
      if (my !== token) return
      run.value = res.run
      for (const e of res.events) push(e)
      if (!ended.value) open(w, id, my)
    } catch (e) {
      if (my === token) error.value = apiErrorMessage(e, 'Couldn’t load the run.')
    }
  }

  watch([wikiId, runId], load, { immediate: true })
  onScopeDispose(() => {
    token++
    close()
  })

  const ended = computed(() => {
    const e = [...events.value].reverse().find((x) => x.type === 'run.ended')
    return (e?.data as RunEnded | undefined) ?? null
  })

  const status = computed(() => ended.value?.status ?? run.value?.status ?? 'queued')
  const active = computed(() => status.value === 'queued' || status.value === 'running')

  /** The agent's prose: the plan first, then its notes between tool calls. */
  const texts = computed(() => {
    // Text arrives in 250 ms chunks; chunks with no tool call between them are one block.
    const out: string[] = []
    let open = false
    for (const e of events.value) {
      if (e.type === 'text') {
        if (open) out[out.length - 1] += e.data.text
        else out.push(e.data.text)
        open = true
      } else if (e.type === 'tool.call') open = false
    }
    return out.map((t) => t.trim()).filter(Boolean)
  })

  const steps = computed<RunStep[]>(() => {
    const out = new Map<string, RunStep>()
    for (const e of events.value) {
      if (e.type === 'tool.call') out.set(e.data.id, { id: e.data.id, tool: e.data.tool, label: e.data.label, state: 'running' })
      else if (e.type === 'tool.result') {
        const s = out.get(e.data.id)
        if (s) out.set(s.id, { ...s, state: e.data.ok ? 'ok' : 'error', error: e.data.error })
      }
    }
    const list = [...out.values()]
    // A run that ended leaves no spinner behind.
    if (!active.value) for (const s of list) if (s.state === 'running') s.state = 'error'
    return list
  })

  /** Pages written, live (best effort) until the run ends, then the change's own list. */
  const pages = computed<RunFile[]>(() => {
    const final = ended.value?.status === 'applied' ? (ended.value.files ?? run.value?.files ?? []) : null
    if (final?.length) return final.filter((f) => f.path.startsWith('wiki/') || f.path === 'index.md')
    const m = new Map<string, RunFile['op']>()
    for (const e of events.value) if (e.type === 'page.written') m.set(e.data.path, e.data.op)
    return [...m].map(([path, op]) => ({ path, op }))
  })

  const notes = computed(() => events.value.filter((e) => e.type === 'run.note').map((e) => (e.data as { text: string }).text))
  const warnings = computed<RunWarning[]>(() => (ended.value?.warnings?.length ? ended.value.warnings : events.value.filter((e) => e.type === 'run.warning').map((e) => e.data as RunWarning)))
  const usage = computed(() => {
    const u = [...events.value].reverse().find((e) => e.type === 'usage')
    return (u?.data as AgentRunEventData['usage'] | undefined) ?? null
  })
  const statusDetail = computed(() => {
    const s = [...events.value].reverse().find((e) => e.type === 'run.status')
    return (s?.data as AgentRunEventData['run.status'] | undefined)?.detail ?? null
  })

  async function cancel() {
    if (!wikiId.value || !run.value) return
    await $fetch(`/api/wikis/${wikiId.value}/runs/${run.value.id}/cancel`, { method: 'POST' })
  }

  /** **Retry**: a new run for the same source and instruction. Resolves with it. */
  async function retry(): Promise<AgentRun> {
    const r = run.value!
    return $fetch<AgentRun>(`/api/wikis/${wikiId.value}/runs`, {
      method: 'POST',
      body: { operation: 'ingest', sourceId: r.sourceId, instruction: r.instruction ?? undefined, retryOf: r.id },
    })
  }

  function onEvent(fn: Listener) {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }

  return { run, events, error, status, active, ended, texts, steps, pages, notes, warnings, usage, statusDetail, cancel, retry, reload: load, onEvent }
}

export type AgentRunState = ReturnType<typeof useAgentRun>
