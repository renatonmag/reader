// URL slugs for wikis. Plain TS (no Nitro auto-imports) so scripts can use it.

export const SLUG_MAX = 60
/** Slugs that would shadow app routes or read badly as a wiki URL. */
export const RESERVED_SLUGS = new Set(['new', 'settings', 'api'])

/** "Café Société: notes!" → "cafe-societe-notes". Never empty, never reserved. */
export function slugifyWikiName(name: string) {
  const base = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_MAX)
    .replace(/-+$/, '')
  if (!base) return 'wiki'
  return RESERVED_SLUGS.has(base) ? `${base}-wiki` : base
}

/** `base`, or `base-2`, `base-3`… (cut to fit 60 chars), whichever isn't in `taken`. */
export function uniqueSlug(base: string, taken: Set<string>) {
  if (!taken.has(base)) return base
  for (let n = 2; ; n++) {
    const suffix = `-${n}`
    const candidate = `${base.slice(0, SLUG_MAX - suffix.length).replace(/-+$/, '')}${suffix}`
    if (!taken.has(candidate)) return candidate
  }
}
