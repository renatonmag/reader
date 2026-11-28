// F6 run limits (PRD *Limits*). Each one can be overridden with an `AGENT_*`
// env var for testing; read at call time so tests can change them.

const num = (name: string, fallback: number) => {
  const v = Number(process.env[name])
  return Number.isFinite(v) && v > 0 ? v : fallback
}

export function limits() {
  return {
    /** Tool calls per run, counted on the host from the stream. */
    toolCalls: num('AGENT_MAX_TOOL_CALLS', 40),
    /** The SDK's `maxTurns`. */
    turns: num('AGENT_MAX_TURNS', 30),
    /** The SDK's `maxBudgetUsd` (an estimate; a cap against loops). */
    budgetUsd: num('AGENT_MAX_BUDGET_USD', 0.5),
    /** Model requests per run, at the proxy. */
    modelRequests: num('AGENT_MAX_MODEL_REQUESTS', 60),
    /** Wall clock from `running`. */
    wallMs: num('AGENT_MAX_WALL_MS', 10 * 60 * 1000),
    /** The copy's size after the run. */
    workspaceBytes: num('AGENT_MAX_WORKSPACE_BYTES', 50 * 1024 * 1024),
    /** Accepted changes per run (under the storage cap of 200). */
    changedFiles: num('AGENT_MAX_CHANGED_FILES', 60),
    /** One page. Bigger pages are dropped with a warning. */
    pageBytes: num('AGENT_MAX_PAGE_BYTES', 200 * 1024),
    /** Refused at enqueue above this. */
    sourceWords: num('AGENT_MAX_SOURCE_WORDS', 50_000),
    /** Up to this many words the whole source goes in the prompt; above, an outline. */
    inlineSourceWords: num('AGENT_INLINE_SOURCE_WORDS', 12_000),
    /** Text deltas are coalesced into one event per this many ms. */
    textCoalesceMs: num('AGENT_TEXT_COALESCE_MS', 250),
  }
}

export type Limits = ReturnType<typeof limits>
