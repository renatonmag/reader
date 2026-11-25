import type { WikiSummary } from '../../shared/types'
import { wikiRepo } from './wiki-repo'
import type { Wiki } from './wikis'

/** Adds the page count (markdown files under `wiki/`) read from the repo. */
export async function withPageCount(wiki: Wiki): Promise<WikiSummary> {
  const pageCount = await wikiRepo
    .listTree(wiki.id)
    .then((paths) => paths.filter((p) => p.startsWith('wiki/') && p.endsWith('.md')).length)
    .catch(() => null)
  return { ...wiki, pageCount }
}
