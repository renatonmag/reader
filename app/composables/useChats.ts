import type { UIMessage } from 'ai'
import type { ChatContext, ChatThread, ForkPoint } from '~~/shared/types'

const KEY = 'pdf-reader:chats'

function read(): ChatThread[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]')
  } catch {
    return []
  }
}

/** All threads, persisted in localStorage, grouped by PDF (docId). */
export function useChats() {
  const all = useState<ChatThread[]>('chats', () => read())
  const activeId = useState<string | null>('active-chat', () => null)

  const persist = () => localStorage.setItem(KEY, JSON.stringify(all.value))

  const byId = (id: string | null | undefined) => all.value.find((c) => c.id === id) ?? null

  /** Root threads only: branches live inside their parent conversation. */
  function forDoc(docId: string | null) {
    return all.value
      .filter((c) => c.docId === docId && !c.fork)
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }

  function create(docId: string, context: ChatContext) {
    const now = Date.now()
    const chat: ChatThread = {
      id: crypto.randomUUID(),
      docId,
      title: titleFor(context),
      context,
      messages: [],
      createdAt: now,
      updatedAt: now,
    }
    all.value = [chat, ...all.value]
    activeId.value = chat.id
    persist()
    return chat
  }

  /** Start a branch from a span of text in one message of `parentId`. */
  function fork(point: ForkPoint) {
    const parent = byId(point.threadId)
    if (!parent) return null
    const now = Date.now()
    const chat: ChatThread = {
      id: crypto.randomUUID(),
      docId: parent.docId,
      title: forkTitle(point.quote),
      context: parent.context,
      messages: [],
      createdAt: now,
      updatedAt: now,
      fork: point,
    }
    all.value = [...all.value, chat]
    activeId.value = chat.id
    persist()
    return chat
  }

  /** Branches forked directly from `threadId`, oldest first. */
  function children(threadId: string) {
    return all.value
      .filter((c) => c.fork?.threadId === threadId)
      .sort((a, b) => a.createdAt - b.createdAt)
  }

  /** Root → … → thread. */
  function path(threadId: string) {
    const out: ChatThread[] = []
    let cur = byId(threadId)
    while (cur && out.length < 100) {
      out.unshift(cur)
      cur = cur.fork ? byId(cur.fork.threadId) : null
    }
    return out
  }

  function rootOf(threadId: string | null) {
    return threadId ? (path(threadId)[0] ?? null) : null
  }

  /**
   * The conversation a branch inherits: its ancestors' messages, each cut
   * off right after the message the next branch was forked from.
   */
  function history(threadId: string): UIMessage[] {
    const chain = path(threadId)
    const out: UIMessage[] = []
    for (let i = 0; i < chain.length - 1; i++) {
      const cut = chain[i + 1]!.fork!.messageId
      const msgs = chain[i]!.messages
      const idx = msgs.findIndex((m) => m.id === cut)
      out.push(...(idx === -1 ? msgs : msgs.slice(0, idx + 1)))
    }
    return out
  }

  function descendants(threadId: string): string[] {
    return children(threadId).flatMap((c) => [c.id, ...descendants(c.id)])
  }

  function saveMessages(id: string, messages: UIMessage[]) {
    const chat = all.value.find((c) => c.id === id)
    if (!chat) return
    chat.messages = messages
    chat.updatedAt = Date.now()
    const firstQuestion = messages.find((m) => m.role === 'user')
    if (firstQuestion && !chat.fork && chat.title === titleFor(chat.context)) {
      const q = firstQuestion.parts.map((p) => (p.type === 'text' ? p.text : '')).join(' ')
      chat.title = `${titleFor(chat.context)} · ${truncate(q, 40)}`
    }
    all.value = [...all.value]
    persist()
  }

  /** Deletes a thread and every branch under it. */
  function remove(id: string) {
    const gone = new Set([id, ...descendants(id)])
    const parentId = byId(id)?.fork?.threadId ?? null
    all.value = all.value.filter((c) => !gone.has(c.id))
    if (activeId.value && gone.has(activeId.value)) activeId.value = parentId
    persist()
  }

  const active = computed(() => byId(activeId.value))

  return {
    all, activeId, active, byId, forDoc, create, fork, children, path, rootOf, history,
    descendants, saveMessages, remove,
  }
}

export function titleFor(context: ChatContext) {
  switch (context.kind) {
    case 'document':
      return 'Whole document'
    case 'note':
      return context.path.split('/').pop()!.replace(/\.(md|markdown)$/i, '')
    case 'pages':
      return context.pages.length === 1
        ? `Page ${context.pages[0]}`
        : `Pages ${compactRanges(context.pages)}`
    case 'selection':
      return `"${truncate(context.text, 28)}" (p. ${context.page})`
  }
}

export function forkTitle(quote: string) {
  return `"${truncate(quote, 40)}"`
}

export function truncate(s: string, n: number) {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t
}

/** [1,2,3,5,7,8] -> "1–3, 5, 7–8" */
export function compactRanges(nums: number[]) {
  const sorted = [...nums].sort((a, b) => a - b)
  const out: string[] = []
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i]!
    let end = start
    while (sorted[i + 1] === end + 1) end = sorted[++i]!
    out.push(start === end ? `${start}` : `${start}–${end}`)
  }
  return out.join(', ')
}
