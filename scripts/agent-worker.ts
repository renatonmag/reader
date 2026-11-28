// `npm run agent:worker`: the F6 worker on its own (AGENT_WORKER=separate in
// the web process). Same loop as the inline one; stops cleanly on SIGINT/SIGTERM.
import { backfillContentHashes, bootChecks, closeListener, startWorker } from '../server/lib/agent'
import { prepareSync } from '../server/lib/wiki'
import { closePool } from '../server/utils/db'

prepareSync()
await bootChecks()
await backfillContentHashes()
const worker = startWorker({ mode: 'separate' })
console.info(`[agent] Worker ${worker.id} started (pid ${process.pid}).`)

let stopping = false
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    if (stopping) return
    stopping = true
    console.info('[agent] Stopping after the current run…')
    await worker.stop()
    await closeListener()
    await closePool()
    process.exit(0)
  })
}
