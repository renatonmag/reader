// The agent runner seam (PRD *Inside a run*): `DockerRunner` starts the
// sandbox container, `FakeRunner` plays a script for tests. Both yield
// messages shaped like the Claude Agent SDK's.

/** The parts of the Agent SDK's messages the host reads. Unknown fields pass through. */
export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; is_error?: boolean; content?: unknown }
  | { type: string; [k: string]: unknown }

export interface Usage {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
}

export type SDKMessage =
  | { type: 'system'; subtype: string; [k: string]: unknown }
  | { type: 'stream_event'; event: { type: string; delta?: { type: string; text?: string }; [k: string]: unknown } }
  | { type: 'assistant'; message: { id?: string; content: ContentBlock[]; usage?: Usage }; parent_tool_use_id?: string | null }
  | { type: 'user'; message: { content: ContentBlock[] | string }; parent_tool_use_id?: string | null }
  | {
      type: 'result'
      subtype: 'success' | 'error_max_turns' | 'error_during_execution' | 'error_max_budget_usd' | string
      is_error?: boolean
      result?: string
      num_turns?: number
      total_cost_usd?: number
      usage?: Usage
      modelUsage?: Record<string, unknown>
      permission_denials?: { tool_name: string; tool_input?: unknown }[]
      errors?: string[]
    }

export interface RunnerInput {
  prompt: string
  systemPrompt: string
  model: string
  limits: { turns: number; budgetUsd: number }
}

export interface RunSpec {
  runId: string
  /** `<AGENT_RUN_DIR>/<runId>`, holding `wiki/` and `sock/`. */
  runDir: string
  input: RunnerInput
}

export interface AgentRunner {
  readonly name: 'sdk' | 'fake'
  /** The image the run uses, for the run row. */
  readonly image: string | null
  run(spec: RunSpec, signal: AbortSignal): AsyncIterable<SDKMessage>
}

/** A runner failure with a reason in plain words. */
export class RunFailure extends Error {
  constructor(
    message: string,
    readonly log?: string,
  ) {
    super(message)
  }
}
