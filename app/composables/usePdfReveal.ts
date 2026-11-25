/**
 * A request for the PDF viewer to scroll to something: a thread's
 * highlighted passage on `page`, or just the page when there is no passage.
 * `n` changes on every request so asking twice for the same spot still fires.
 */
export interface PdfRevealRequest {
  page: number
  threadId?: string
  n: number
}

export function usePdfReveal() {
  const request = useState<PdfRevealRequest | null>('pdf-reveal', () => null)
  function reveal(page: number, threadId?: string) {
    request.value = { page, threadId, n: (request.value?.n ?? 0) + 1 }
  }
  return { request, reveal }
}
