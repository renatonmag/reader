import {
  convertToModelMessages,
  createUIMessageStreamResponse,
  streamText,
  toUIMessageStream,
} from 'ai'
import type { ChatContext, ChatRequestBody } from '~~/shared/types'

const MAX_CONTEXT_CHARS = 40_000

export default defineEventHandler(async (event) => {
  const { messages, context, docName, history, forkQuote } = await readBody<ChatRequestBody>(event)
  if (!Array.isArray(messages)) {
    throw createError({ statusCode: 400, statusMessage: 'messages must be an array' })
  }

  const result = streamText({
    model: getChatModel(),
    instructions: buildInstructions(docName, context, forkQuote),
    // A branch continues its ancestors' conversation up to the fork point.
    messages: await convertToModelMessages([...(Array.isArray(history) ? history : []), ...messages]),
  })

  return createUIMessageStreamResponse({
    stream: toUIMessageStream({ stream: result.stream }),
  })
})

function buildInstructions(docName: string, context: ChatContext | undefined, forkQuote?: string) {
  const base =
    context?.kind === 'note'
      ? `You are a helpful assistant answering questions about the notes bundle "${docName}".`
      : `You are a helpful assistant answering questions about the PDF "${docName}".`
  const head = forkQuote
    ? `${base}\nThis is a side thread. The user branched off from this passage of the conversation and wants to explore it:\n<focus>\n${forkQuote.slice(0, 4000)}\n</focus>`
    : base
  if (!context || context.kind === 'document') {
    return `${head}\nScope: the whole document`
  }
  const scope =
    context.kind === 'note'
      ? `the markdown note "${context.path}"`
      : context.kind === 'pages'
      ? `page${context.pages.length > 1 ? 's' : ''} ${context.pages.join(', ')}`
      : `a passage selected on page ${context.page}`
  const text = context.text.slice(0, MAX_CONTEXT_CHARS)
  return `${head}\nScope: ${scope}\nAnswer using the context below.\n<context>\n${text}\n</context>`
}
