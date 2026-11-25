// Permanently removes wikis deleted more than 30 days ago (F2.11): their
// trashed repos and their rows. Run by hand or from cron until pg-boss exists.
//
//   npm run wiki:purge                 # lists what it will remove, asks to confirm
//   npm run wiki:purge -- --yes        # no prompt (for cron)
//   npm run wiki:purge -- --days 0     # include wikis deleted today
//   npm run wiki:purge -- --dry-run    # only list
import { parseArgs } from 'node:util'
import { createInterface } from 'node:readline/promises'
import { closePool } from '../server/utils/db'
import { TRASH_DAYS, wikiStore } from '../server/utils/wikis'

const { values } = parseArgs({
  options: {
    days: { type: 'string', default: String(TRASH_DAYS) },
    yes: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
  },
})

const days = Number(values.days)
if (!Number.isInteger(days) || days < 0) {
  console.error('--days must be a whole number of days, 0 or more.')
  process.exit(1)
}

try {
  const expired = await wikiStore.expired(days)
  if (!expired.length) {
    console.log(`No wikis deleted more than ${days} days ago.`)
  } else {
    console.log(`Deleted more than ${days} days ago:`)
    for (const w of expired) console.log(`  ${w.id}  ${w.name}  (deleted ${w.deletedAt.slice(0, 10)})`)
    if (!values['dry-run']) {
      let ok = values.yes
      if (!ok) {
        const rl = createInterface({ input: process.stdin, output: process.stdout })
        ok = (await rl.question(`Permanently remove these ${expired.length}? This cannot be undone. [y/N] `)).trim().toLowerCase() === 'y'
        rl.close()
      }
      if (ok) {
        for (const w of expired) await wikiStore.purge(w.id)
        console.log(`Removed ${expired.length}.`)
      } else {
        console.log('Nothing removed.')
      }
    }
  }
} finally {
  await closePool()
}
