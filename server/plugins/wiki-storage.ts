import { prepareSync, sweepWikiData, wikiDirIds, wikis } from '../lib/wiki'
import { ensureBlobStoreReadySync } from '../utils/blob-store'
import { assertIngestEnvSafe } from '../utils/ingest/safe-fetch'
import { sourceStore } from '../utils/sources'

// Fail at boot if the data dir or the blob dir is unusable, or old git repos
// are still there. Before any request: finish changes a crash interrupted
// (their files). Then, in the background: record those changes, drop stale
// run stages and leases, report wiki directories and rows that don't match,
// and sweep sources (F3.16).
export default defineNitroPlugin(() => {
  const prepared = prepareSync()
  ensureBlobStoreReadySync()
  assertIngestEnvSafe()
  if (prepared.unreadable.length) console.warn(`[wiki] Unreadable journal files (left in place): ${prepared.unreadable.join(', ')}`)
  void (async () => {
    try {
      const { recorded, stagesRemoved } = await sweepWikiData(prepared)
      if (recorded) console.warn(`[wiki] Finished ${recorded} interrupted changes.`)
      if (stagesRemoved) console.warn(`[wiki] Removed ${stagesRemoved} stale run stages.`)
      for (const f of prepared.failed) console.error(`[wiki] Could not finish change ${f.id}:`, f.error)
      const ids = wikiDirIds()
      const { dirsWithoutRow, rowsWithoutDir } = await wikis.orphans(ids)
      if (dirsWithoutRow.length) console.warn(`[wiki] Wiki directories with no row (left in place): ${dirsWithoutRow.join(', ')}`)
      if (rowsWithoutDir.length) console.warn(`[wiki] Wikis whose directory is missing: ${rowsWithoutDir.join(', ')}`)
      const live = (await wikis.liveIds()).filter((id) => ids.includes(id))
      const { blobsDeleted, rowsRecreated } = await sourceStore.sweep(live)
      if (blobsDeleted) console.warn(`[sources] Deleted ${blobsDeleted} unreferenced blobs.`)
      if (rowsRecreated) console.warn(`[sources] Re-created ${rowsRecreated} source rows from manifests.`)
    } catch (e) {
      console.error('[wiki] Startup sweep failed:', e)
    }
  })()
})
