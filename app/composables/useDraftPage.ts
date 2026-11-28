import type { DraftPage } from '~~/shared/types'
import type { AgentRunState } from './useAgentRun'

/**
 * A page from a running run's copy (F6.19): fetched once, re-fetched on each
 * `page.written` for its path (at most once a second), and, when the run ends,
 * either `live` (the run applied it: show the live page) or `discarded`.
 */
export function useDraftPage(wikiId: Ref<string | null | undefined>, run: AgentRunState, path: Ref<string | null>) {
  const page = ref<DraftPage | null>(null)
  const state = ref<'loading' | 'draft' | 'live' | 'discarded' | 'missing'>('loading')
  let timer: ReturnType<typeof setTimeout> | null = null
  let lastFetch = 0
  let token = 0

  async function fetchDraft() {
    const my = ++token
    lastFetch = Date.now()
    const w = wikiId.value
    const id = run.run.value?.id
    const p = path.value
    if (!w || !id || !p) return
    try {
      const d = await $fetch<DraftPage>(`/api/wikis/${w}/runs/${id}/files/${p.split('/').map(encodeURIComponent).join('/')}`)
      if (my !== token) return
      page.value = d
      state.value = 'draft'
    } catch {
      if (my !== token) return
      if (!run.active.value) settle()
      else if (!page.value) state.value = 'missing'
    }
  }

  function schedule() {
    if (timer) return
    const wait = Math.max(0, 1000 - (Date.now() - lastFetch))
    timer = setTimeout(() => {
      timer = null
      void fetchDraft()
    }, wait)
  }

  function settle() {
    const ended = run.ended.value
    const applied = ended?.status === 'applied' && (ended.files ?? []).some((f) => f.path === path.value && f.op !== 'delete')
    state.value = applied ? 'live' : 'discarded'
  }

  const off = run.onEvent((e) => {
    if (e.type === 'page.written' && e.data.path === path.value) schedule()
    if (e.type === 'run.ended') {
      token++
      if (timer) clearTimeout(timer)
      timer = null
      settle()
    }
  })

  watch(
    path,
    () => {
      page.value = null
      state.value = 'loading'
      if (run.active.value) void fetchDraft()
      else settle()
    },
    { immediate: true },
  )

  onScopeDispose(() => {
    off()
    token++
    if (timer) clearTimeout(timer)
  })

  return { page, state }
}
