// Page markers in PDF sources (F4): a paragraph that is only `[Page 12](#page-12)`.
// The converter writes them, the viewer turns them into dividers with
// `id="page-12"`, and citations point at `raw/<slug>.md#page-12` (F11).

export const pageAnchor = (n: number) => `page-${n}`

/** The marker line for page `n`. */
export const pageMarker = (n: number) => `[Page ${n}](#${pageAnchor(n)})`

/** Matches a whole marker line; group 1 is the page number. */
export const PAGE_MARKER_LINE = /^\[Page (\d+)\]\(#page-\1\)$/

/** For rendered HTML: the page number if this link is a marker (`Page 12` → `#page-12`), else null. */
export function markerPage(text: string, href: string | null): number | null {
  const m = /^Page (\d+)$/.exec(text.trim())
  return m && href === `#${pageAnchor(Number(m[1]))}` ? Number(m[1]) : null
}
