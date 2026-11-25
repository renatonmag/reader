import type { WikiSummary, WikiTemplateInfo } from '~~/shared/types'

/** The message from an API error body (`{ data: { message } }`), or a fallback. */
export function apiErrorMessage(e: unknown, fallback: string) {
  const data = (e as { data?: { data?: { message?: string }; message?: string } })?.data
  return data?.data?.message || fallback
}

export function apiErrorCode(e: unknown) {
  return (e as { data?: { data?: { error?: string } } })?.data?.data?.error
}

/** The owner's wikis (F2), shared across pages. */
export function useWikis() {
  const wikis = useState<WikiSummary[]>('wikis', () => [])
  const loaded = useState('wikis-loaded', () => false)
  const templates = useState<WikiTemplateInfo[]>('wiki-templates', () => [])
  /** A one-off message for the home page, e.g. after a delete. */
  const flash = useState<string>('wikis-flash', () => '')

  async function refresh() {
    wikis.value = await $fetch<WikiSummary[]>('/api/wikis')
    loaded.value = true
  }

  async function loadTemplates() {
    if (!templates.value.length) templates.value = await $fetch<WikiTemplateInfo[]>('/api/templates')
    return templates.value
  }

  const templateName = (id: string) => templates.value.find((t) => t.id === id)?.name ?? id

  function upsert(w: WikiSummary) {
    wikis.value = [w, ...wikis.value.filter((x) => x.id !== w.id)]
  }

  async function create(name: string, template: string) {
    const w = await $fetch<WikiSummary>('/api/wikis', { method: 'POST', body: { name, template } })
    upsert(w)
    return w
  }

  async function rename(id: string, name: string) {
    const w = await $fetch<WikiSummary>(`/api/wikis/${id}`, { method: 'PATCH', body: { name } })
    upsert(w)
    return w
  }

  async function remove(id: string, confirmName: string) {
    const res = await $fetch<{ name: string; trashDays: number }>(`/api/wikis/${id}`, {
      method: 'DELETE',
      body: { confirmName },
    })
    wikis.value = wikis.value.filter((x) => x.id !== id)
    flash.value = `Deleted “${res.name}”. It can be restored from the server for ${res.trashDays} days.`
    return res
  }

  return { wikis, loaded, templates, flash, refresh, loadTemplates, templateName, create, rename, remove }
}
