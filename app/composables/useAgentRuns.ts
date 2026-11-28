import type { AgentRun } from '~~/shared/types'

/** An error from starting a run, with the PRD's error code. */
export interface StartRunError {
  status: number
  error: string
  message: string
  runId?: string
}

/**
 * The wiki's runs (F6): which one the panel shows (the active run, else the
 * latest), and starting one for a source (**Send to agent**).
 */
export function useAgentRuns(wikiId: Ref<string | null | undefined>) {
  const runs = ref<AgentRun[]>([])
  /** The run the panel's card shows. */
  const shownId = ref<string | null>(null)

  async function refresh() {
    if (!wikiId.value) return
    runs.value = await $fetch<AgentRun[]>(`/api/wikis/${wikiId.value}/runs`, { query: { limit: 20 } })
    if (!shownId.value || !runs.value.some((r) => r.id === shownId.value)) shownId.value = runs.value[0]?.id ?? null
  }

  watch(
    wikiId,
    () => {
      runs.value = []
      shownId.value = null
      refresh().catch(() => {})
    },
    { immediate: true },
  )

  function show(id: string) {
    shownId.value = id
  }

  async function start(sourceId: string, instruction?: string): Promise<AgentRun> {
    try {
      const run = await $fetch<AgentRun>(`/api/wikis/${wikiId.value}/runs`, {
        method: 'POST',
        body: { operation: 'ingest', sourceId, instruction: instruction || undefined },
      })
      runs.value = [run, ...runs.value]
      shownId.value = run.id
      return run
    } catch (e) {
      const data = (e as { data?: { data?: { runId?: string } } }).data?.data
      if (apiErrorCode(e) === 'run_queued' && data?.runId) shownId.value = data.runId
      throw {
        status: (e as { statusCode?: number }).statusCode ?? 0,
        error: apiErrorCode(e) ?? 'internal',
        message: apiErrorMessage(e, 'Couldn’t start the agent.'),
        runId: data?.runId,
      } satisfies StartRunError
    }
  }

  return { runs, shownId, refresh, show, start }
}
