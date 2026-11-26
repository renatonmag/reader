import { ensureBlobStoreReadySync } from '../utils/blob-store'
import { assertIngestEnvSafe } from '../utils/ingest/safe-fetch'
import { sourceStore } from '../utils/sources'
import { wikiRepo } from '../utils/wiki-repo'
import { wikiStore } from '../utils/wikis'

// F2/F3: fail at boot if git, the data dir or the blob dir is missing, then
// sweep leftovers from crashes (F2.14, F3.16), log repos and rows that don't
// match, and give older repos the settings that keep them small (F3.14).
export default defineNitroPlugin(() => {
  wikiRepo.ensureReadySync()
  ensureBlobStoreReadySync()
  assertIngestEnvSafe()
  void (async () => {
    try {
      const ids = await wikiRepo.sweep()
      const { reposWithoutRow, rowsWithoutRepo } = await wikiStore.orphans(ids)
      if (reposWithoutRow.length) console.warn(`[wiki] Repos with no wiki row (left in place): ${reposWithoutRow.join(', ')}`)
      if (rowsWithoutRepo.length) console.warn(`[wiki] Wikis whose repo is missing: ${rowsWithoutRepo.join(', ')}`)
      for (const id of ids) await wikiRepo.ensureSettings(id).catch((e) => console.warn(`[wiki] Settings for ${id}:`, e))
      const live = (await wikiStore.liveIds()).filter((id) => ids.includes(id))
      const { blobsDeleted, rowsRecreated } = await sourceStore.sweep(live)
      if (blobsDeleted) console.warn(`[sources] Deleted ${blobsDeleted} unreferenced blobs.`)
      if (rowsRecreated) console.warn(`[sources] Re-created ${rowsRecreated} source rows from manifests.`)
    } catch (e) {
      console.error('[wiki] Startup sweep failed:', e)
    }
  })()
})
