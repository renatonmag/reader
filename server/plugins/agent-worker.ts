import { backfillContentHashes, bootChecks, startWorker, workerMode } from '../lib/agent'

// F6: the agent worker. `AGENT_WORKER=inline` (default) runs the loop in this
// process; `separate` leaves it to `npm run agent:worker`; `off` runs none.
// Started after the wiki storage plugin, outside any request handler.
export default defineNitroPlugin((nitro) => {
  void backfillContentHashes()
    .then((n) => n && console.info(`[agent] Set content hashes on ${n} sources.`))
    .catch((e) => console.error('[agent] Content-hash backfill failed:', e))
  void bootChecks().catch((e) => console.error('[agent] Boot checks failed:', e))
  if (workerMode() !== 'inline') return
  const worker = startWorker({ mode: 'inline' })
  nitro.hooks.hook('close', () => worker.stop())
})
