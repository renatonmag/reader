// One write operation at a time per wiki (F3.8), within this process. The
// parent PRD runs one server process, so an in-memory lock is enough.

const held = new Set<string>()

/** Takes the wiki's lock, or returns null if it's held. Call the result to release. */
export function tryLockWiki(wikiId: string): (() => void) | null {
  if (held.has(wikiId)) return null
  held.add(wikiId)
  let released = false
  return () => {
    if (released) return
    released = true
    held.delete(wikiId)
  }
}

export const isWikiLocked = (wikiId: string) => held.has(wikiId)
