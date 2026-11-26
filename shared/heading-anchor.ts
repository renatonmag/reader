// Heading anchors, GitHub-style. The ingest converter and the viewer both use
// this, so a citation like raw/<slug>.md#<anchor> points where it says (F3, F11).

/** "Model Architecture (v2)" → "model-architecture-v2". */
export function headingSlug(text: string) {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-')
}

/** A slugger for one document: repeats get `-1`, `-2`, … in document order. */
export function createSlugger() {
  const seen = new Map<string, number>()
  return (text: string) => {
    const base = headingSlug(text)
    let slug = base
    if (seen.has(base)) {
      let n = seen.get(base)!
      do slug = `${base}-${++n}`
      while (seen.has(slug))
      seen.set(base, n)
    }
    seen.set(slug, 0)
    return slug
  }
}
