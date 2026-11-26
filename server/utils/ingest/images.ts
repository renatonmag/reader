// Image type detection by magic number (F3). The Content-Type header is never
// trusted. SVG is deliberately not supported: it can carry scripts.

export type ImageExt = 'png' | 'jpg' | 'gif' | 'webp' | 'avif'

export const IMAGE_TYPES: Record<ImageExt, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
}

const ascii = (b: Uint8Array, start: number, end: number) => String.fromCharCode(...b.subarray(start, end))

/** The image type of these bytes, or null if they aren't one of the allowed types. */
export function sniffImage(b: Uint8Array): ImageExt | null {
  if (b.length < 12) return null
  if (b[0] === 0x89 && ascii(b, 1, 4) === 'PNG' && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'png'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg'
  const gif = ascii(b, 0, 6)
  if (gif === 'GIF87a' || gif === 'GIF89a') return 'gif'
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return 'webp'
  if (ascii(b, 4, 8) === 'ftyp') {
    // Major brand, then compatible brands up to the end of the ftyp box.
    const boxSize = Math.min(((b[0]! << 24) | (b[1]! << 16) | (b[2]! << 8) | b[3]!) >>> 0, b.length, 64)
    const brands = [ascii(b, 8, 12)]
    for (let i = 16; i + 4 <= boxSize; i += 4) brands.push(ascii(b, i, i + 4))
    if (brands.includes('avif') || brands.includes('avis')) return 'avif'
  }
  return null
}

/** The URL to fetch for an <img>: the largest `srcset` candidate up to 2000 px wide, else `src`. */
export function pickImageUrl(src: string | null, srcset: string | null): string | null {
  if (srcset) {
    const candidates = srcset
      .split(/,\s+(?=\S)/)
      .map((c) => c.trim().split(/\s+/))
      .filter((p) => p[0])
      .map(([url, d]) => {
        const m = /^(\d+(?:\.\d+)?)([wx])$/.exec(d ?? '')
        return { url: url!, w: m?.[2] === 'w' ? Number(m[1]) : null, x: m?.[2] === 'x' ? Number(m[1]) : d ? null : 1 }
      })
    const byWidth = candidates.filter((c) => c.w !== null && c.w <= 2000).sort((a, b) => b.w! - a.w!)
    if (byWidth[0]) return byWidth[0].url
    const smallest = candidates.filter((c) => c.w !== null).sort((a, b) => a.w! - b.w!)
    if (smallest[0] && !src) return smallest[0].url
    const byDensity = candidates.filter((c) => c.x !== null).sort((a, b) => b.x! - a.x!)
    if (byDensity[0]) return byDensity[0].url
  }
  return src
}
