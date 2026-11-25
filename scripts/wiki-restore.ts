// Brings back a deleted wiki (F2.11). It must still be in the trash.
//
//   npm run wiki:restore -- <id or slug>
import { closePool } from '../server/utils/db'
import { WikiError, wikiStore } from '../server/utils/wikis'

const target = process.argv[2]
if (!target) {
  console.error('Usage: npm run wiki:restore -- <id or slug>')
  process.exit(1)
}

try {
  const wiki = await wikiStore.restore(target)
  console.log(`Restored "${wiki.name}" (${wiki.id}) at /w/${wiki.slug}`)
} catch (e) {
  console.error(e instanceof WikiError ? e.message : e)
  process.exitCode = 1
} finally {
  await closePool()
}
