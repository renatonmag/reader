import { wikiRepo } from '../utils/wiki-repo'
import { wikiStore } from '../utils/wikis'

// F2: fail at boot if git or the data dir is missing, then sweep leftovers
// from a crash mid-create (F2.14) and log repos and rows that don't match.
export default defineNitroPlugin(() => {
  wikiRepo.ensureReadySync()
  void (async () => {
    try {
      const ids = await wikiRepo.sweep()
      const { reposWithoutRow, rowsWithoutRepo } = await wikiStore.orphans(ids)
      if (reposWithoutRow.length) console.warn(`[wiki] Repos with no wiki row (left in place): ${reposWithoutRow.join(', ')}`)
      if (rowsWithoutRepo.length) console.warn(`[wiki] Wikis whose repo is missing: ${rowsWithoutRepo.join(', ')}`)
    } catch (e) {
      console.error('[wiki] Startup sweep failed:', e)
    }
  })()
})
