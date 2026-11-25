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
