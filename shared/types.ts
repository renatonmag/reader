import type { UIMessage } from 'ai'

/** What part of the PDF (or which note of a bundle) a thread is about. */
export type ChatContext =
  | { kind: 'document' }
  /** A thread about a bundle, started from one of its markdown notes. */
  | { kind: 'note'; path: string; text: string }
  | { kind: 'pages'; pages: number[]; text: string }
  | {
      kind: 'selection'
      page: number
      text: string
      /** Character offsets into the page's text layer, for highlighting it in the PDF. */
      start?: number
      end?: number
    }

/**
 * Where a branch was forked from: a span of text inside one message of the
 * parent thread. `start`/`end` are character offsets into the message's
 * rendered text (its textContent), so the span can be turned into a link.
 */
export interface ForkPoint {
  threadId: string
  messageId: string
  quote: string
  start: number
  end: number
}

export interface ChatThread {
  id: string
  /** What the thread belongs to: a PDF (`name:size`) or a bundle (`bundle:<name>`). */
  docId: string
  title: string
  context: ChatContext
  messages: UIMessage[]
  createdAt: number
  updatedAt: number
  /** Set on branches. Root threads (the ones in the sidebar) have none. */
  fork?: ForkPoint
}

export interface ChatRequestBody {
  messages: UIMessage[]
  context: ChatContext
  docName: string
  /** For branches: the ancestor conversation up to the fork point. */
  history?: UIMessage[]
  /** For branches: the passage the user forked from. */
  forkQuote?: string
}

/** A passage in the PDF that a thread is about, highlighted as a link to it. */
export interface PdfMark {
  threadId: string
  page: number
  text: string
  start?: number
  end?: number
  title: string
  active: boolean
}

/** A page type a wiki template's SCHEMA.md defines. */
export interface WikiPageType {
  type: string
  use: string
}

/** A template offered when creating a wiki (F2). */
export interface WikiTemplateInfo {
  id: string
  name: string
  description: string
  pageTypes: WikiPageType[]
}

/** A wiki as the API returns it. Dates are ISO strings. */
export interface WikiSummary {
  id: string
  name: string
  slug: string
  template: string
  createdAt: string
  updatedAt: string
  /** Markdown pages under `wiki/`; null if the repo couldn't be read. */
  pageCount: number | null
}

/** A source in a wiki (F3–F5), as the API returns it. Dates are ISO strings. */
export interface SourceSummary {
  id: string
  kind: 'url' | 'pdf' | 'text'
  /** Logical path of the markdown in the wiki: `raw/<slug>.md`. */
  path: string
  title: string
  url: string | null
  canonicalUrl: string | null
  siteName: string | null
  wordCount: number
  imageCount: number
  /** The original's blob name (`<sha256>.<ext>`); null for pasted text. PDFs are served at `/api/wikis/:id/blobs/<original>`. */
  original: string | null
  /** PDF sources (F4): the number of pages; null for other kinds. */
  pageCount: number | null
  snapshotOf: string | null
  createdAt: string
}

/** A step of `POST /api/wikis/:id/sources`, streamed over SSE. */
export interface IngestProgress {
  /** F3: fetch, extract, images. F4: upload (client side only), open, pages, build. Both: save. */
  step: 'fetch' | 'extract' | 'images' | 'upload' | 'open' | 'pages' | 'build' | 'save'
  detail?: string
}

/** Who holds a wiki's lease (one writer at a time). */
export type LockHolderKind = 'ingest' | 'run' | 'edit'

export type ActivityKind =
  | 'wiki.created'
  | 'wiki.renamed'
  | 'wiki.deleted'
  | 'wiki.restored'
  | 'source.added'
  | 'run.applied'
  | 'run.discarded'
  | 'page.edited'

export type ActivityActor = 'owner' | 'ingest' | 'agent' | 'system'

/** One row of a wiki's activity log: one change, or one lifecycle event. */
export interface ActivityEntry {
  id: string
  wikiId: string
  at: string
  kind: ActivityKind
  actor: ActivityActor
  title: string
  details: Record<string, unknown>
  files: { path: string; op: 'add' | 'update' | 'delete' }[]
}
