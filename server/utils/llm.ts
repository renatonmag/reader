import type { LanguageModel } from 'ai'
import { createStubModel } from './stub-model'

/**
 * The single place that decides which model answers chat requests.
 *
 * Development uses the stub so no API is ever called. To use a real
 * model later, install a provider (e.g. `@ai-sdk/anthropic`) and return
 * it here when `runtimeConfig.llmMode` (env NUXT_LLM_MODE) is 'live':
 *
 *   import { anthropic } from '@ai-sdk/anthropic'
 *   if (mode === 'live') return anthropic('claude-sonnet-5-5')
 */
export function getChatModel(): LanguageModel {
  const mode = useRuntimeConfig().llmMode
  if (mode !== 'stub') {
    console.warn(`[llm] llmMode "${mode}" has no provider wired up; using the stub.`)
  }
  return createStubModel()
}
