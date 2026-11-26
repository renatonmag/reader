import type { IngestProgress, SourceSummary } from '~~/shared/types'

/** An error from adding a source: the PRD's error code, a message, and extras (e.g. the earlier source). */
export interface AddSourceError {
  status: number
  error: string
  message: string
  field?: string
  sourceId?: string
  path?: string
  fetchedAt?: string
  title?: string
}

export interface AddSourceInput {
  url: string
  instruction?: string
  allowDuplicate?: boolean
}

/** Reads `event:`/`data:` blocks from a text/event-stream response. */
async function* readEvents(res: Response) {
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += value
    let i: number
    while ((i = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, i)
      buffer = buffer.slice(i + 2)
      let name = 'message'
      const data: string[] = []
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) name = line.slice(6).trim()
        else if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
      }
      if (data.length) yield { name, data: JSON.parse(data.join('\n')) as unknown }
    }
  }
}

/** A wiki's sources (F3) and adding one by URL, with streamed progress. */
export function useSources(wikiId: Ref<string | null | undefined>) {
  const sources = ref<SourceSummary[]>([])
  const progress = ref<IngestProgress | null>(null)
  const busy = ref(false)
  let controller: AbortController | null = null

  async function refresh() {
    if (!wikiId.value) return
    sources.value = await $fetch<SourceSummary[]>(`/api/wikis/${wikiId.value}/sources`)
  }

  /** Adds a URL. Resolves with the source, or throws an `AddSourceError`. */
  async function add(input: AddSourceInput): Promise<SourceSummary> {
    if (!wikiId.value) throw { status: 0, error: 'invalid', message: 'No wiki open.' } satisfies AddSourceError
    controller?.abort()
    controller = new AbortController()
    busy.value = true
    progress.value = { step: 'fetch' }
    try {
      let res: Response
      try {
        res = await fetch(`/api/wikis/${wikiId.value}/sources`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
          body: JSON.stringify({ kind: 'url', ...input }),
          signal: controller.signal,
        })
      } catch (e) {
        if (controller.signal.aborted) throw { status: 499, error: 'cancelled', message: 'Cancelled.' } satisfies AddSourceError
        throw { status: 0, error: 'network', message: 'Couldn’t reach the server. Check your connection.' } satisfies AddSourceError
      }
      if (!res.ok || !res.headers.get('content-type')?.includes('text/event-stream')) {
        const body = (await res.json().catch(() => null)) as { data?: Partial<AddSourceError> } | null
        throw {
          status: res.status,
          error: body?.data?.error ?? 'internal',
          message: body?.data?.message ?? 'Something went wrong while adding this source.',
          ...body?.data,
        } as AddSourceError
      }
      try {
        for await (const ev of readEvents(res)) {
          if (ev.name === 'progress') progress.value = ev.data as IngestProgress
          else if (ev.name === 'done') {
            const { source } = ev.data as { source: SourceSummary }
            sources.value = [source, ...sources.value.filter((s) => s.id !== source.id)]
            return source
          } else if (ev.name === 'error') throw ev.data as AddSourceError
        }
      } catch (e) {
        if (controller.signal.aborted) throw { status: 499, error: 'cancelled', message: 'Cancelled.' } satisfies AddSourceError
        throw e
      }
      throw { status: 0, error: 'network', message: 'The connection closed before the source was added.' } satisfies AddSourceError
    } finally {
      busy.value = false
      progress.value = null
      controller = null
    }
  }

  function cancel() {
    controller?.abort()
  }

  return { sources, progress, busy, refresh, add, cancel }
}
