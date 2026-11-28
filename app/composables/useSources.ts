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
  /** PDF duplicates: the blob name the earlier source already uses. */
  original?: string
}

export type AddSourceInput =
  | { kind?: 'url'; url: string; instruction?: string; allowDuplicate?: boolean }
  | { kind: 'pdf'; original: string; filename: string; instruction?: string; allowDuplicate?: boolean }

/** Upload progress of a PDF (F4), in bytes. */
export interface UploadProgress {
  loaded: number
  total: number
}

export const PDF_MAX_BYTES = 50 * 1024 * 1024

const fail = (e: AddSourceError) => e

/** `<sha256>.pdf`, the name the server will store the file under. */
async function pdfBlobName(file: File) {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  return `${[...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')}.pdf`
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

/** A wiki's sources (F3) and adding one by URL or PDF (F4), with streamed progress. */
export function useSources(wikiId: Ref<string | null | undefined>) {
  const sources = ref<SourceSummary[]>([])
  const progress = ref<IngestProgress | null>(null)
  const uploadProgress = ref<UploadProgress | null>(null)
  const busy = ref(false)
  let controller: AbortController | null = null
  let xhr: XMLHttpRequest | null = null

  async function refresh() {
    if (!wikiId.value) return
    sources.value = await $fetch<SourceSummary[]>(`/api/wikis/${wikiId.value}/sources`)
  }

  /**
   * Uploads a PDF (F4): checks type and size, asks whether the wiki already has
   * these bytes, then `PUT`s them with XHR so the upload reports progress.
   * Resolves with the staged blob's name, or throws an `AddSourceError`
   * (`duplicate` with the earlier source, before any upload).
   */
  async function uploadPdf(file: File): Promise<string> {
    if (!wikiId.value) throw fail({ status: 0, error: 'invalid', message: 'No wiki open.' })
    if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) {
      throw fail({ status: 415, error: 'not_a_pdf', message: 'This file isn’t a PDF.' })
    }
    if (file.size > PDF_MAX_BYTES) throw fail({ status: 413, error: 'too_large', message: 'This PDF is over 50 MB.' })
    if (!file.size) throw fail({ status: 400, error: 'empty_upload', message: 'The file is empty.' })
    busy.value = true
    progress.value = { step: 'upload' }
    uploadProgress.value = { loaded: 0, total: file.size }
    try {
      const name = await pdfBlobName(file)
      const [earlier] = await $fetch<SourceSummary[]>(`/api/wikis/${wikiId.value}/sources`, { query: { original: name } })
      if (earlier) {
        throw fail({
          status: 409,
          error: 'duplicate',
          message: `Already added as ${earlier.path}.`,
          sourceId: earlier.id,
          path: earlier.path,
          fetchedAt: earlier.createdAt,
          title: earlier.title,
          original: name,
        })
      }
      return await new Promise<string>((resolve, reject) => {
        const req = new XMLHttpRequest()
        xhr = req
        req.open('PUT', `/api/wikis/${wikiId.value}/uploads`)
        req.setRequestHeader('content-type', 'application/pdf')
        req.responseType = 'json'
        req.upload.onprogress = (e) => {
          uploadProgress.value = { loaded: e.loaded, total: e.lengthComputable ? e.total : file.size }
        }
        req.onload = () => {
          const body = req.response as { original?: string; data?: Partial<AddSourceError> } | null
          if (req.status === 201 && body?.original) return resolve(body.original)
          reject(
            fail({
              status: req.status,
              error: body?.data?.error ?? 'internal',
              message: body?.data?.message ?? 'The upload failed.',
              ...body?.data,
            } as AddSourceError),
          )
        }
        req.onerror = () => reject(fail({ status: 0, error: 'network', message: 'Couldn’t reach the server. Check your connection.' }))
        req.onabort = () => reject(fail({ status: 499, error: 'cancelled', message: 'Cancelled.' }))
        req.send(file)
      })
    } catch (e) {
      if ((e as AddSourceError).error) throw e
      throw fail({ status: 0, error: 'network', message: 'Couldn’t reach the server. Check your connection.' })
    } finally {
      xhr = null
      busy.value = false
      progress.value = null
      uploadProgress.value = null
    }
  }

  /** Adds a URL, or converts an uploaded PDF. Resolves with the source, or throws an `AddSourceError`. */
  async function add(input: AddSourceInput): Promise<SourceSummary> {
    if (!wikiId.value) throw { status: 0, error: 'invalid', message: 'No wiki open.' } satisfies AddSourceError
    controller?.abort()
    controller = new AbortController()
    busy.value = true
    progress.value = { step: input.kind === 'pdf' ? 'open' : 'fetch' }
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

  /** **New page** (F5): an empty pasted-text source, created on disk at once. */
  async function createText(instruction?: string): Promise<SourceSummary> {
    if (!wikiId.value) throw { status: 0, error: 'invalid', message: 'No wiki open.' } satisfies AddSourceError
    const source = await $fetch<SourceSummary>(`/api/wikis/${wikiId.value}/sources`, {
      method: 'POST',
      body: { kind: 'text', instruction: instruction || undefined },
    }).catch((e) => {
      throw { status: e?.statusCode ?? 0, error: apiErrorCode(e) ?? 'internal', message: apiErrorMessage(e, 'Couldn’t create the page.') } satisfies AddSourceError
    })
    sources.value = [source, ...sources.value]
    return source
  }

  /** Deletes a pasted-text source (F5). `auto`: the page was left empty, and only goes if it still is. */
  async function removeText(id: string, opts: { auto?: boolean } = {}) {
    if (!wikiId.value) return
    await $fetch(`/api/wikis/${wikiId.value}/sources/${id}`, { method: 'DELETE', query: opts.auto ? { auto: '1' } : undefined })
    sources.value = sources.value.filter((s) => s.id !== id)
  }

  /** Keeps the list's title and word count in step with a text source's saves. */
  function patch(id: string, fields: Partial<SourceSummary>) {
    sources.value = sources.value.map((s) => (s.id === id ? { ...s, ...fields } : s))
  }

  function cancel() {
    controller?.abort()
    xhr?.abort()
  }

  return { sources, progress, uploadProgress, busy, refresh, add, uploadPdf, cancel, createText, removeText, patch }
}
