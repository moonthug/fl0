import type { Flow, ProviderId } from "@fl0/graph"
import type { NodeLogEntry } from "../executor.ts"
import type { ResolvedSkill } from "../skills.ts"

// What an agent node asks of its provider, already rendered: the executor owns templates, the worktree, budgets, retries and events.
export type RunnerRequest = {
  prompt: string
  model?: string
  // fl0's tool names (Claude Code's); each provider maps them onto its own, and may not widen them.
  tools: string[]
  skills: ResolvedSkill[]
  cwd: string
  // cwd is a person's own folder, where a protected file may change by their hand, so it isn't put back.
  shared?: boolean
  // The JSON Schema the answer must match.
  output: Record<string, unknown>
  // The most this one call may spend: the node's budget, capped by what the run has left.
  budgetUsd: number
  maxTurns: number
  // A session of this provider's to carry on.
  resume?: string
  // The running total recorded for that session, for a provider that reports a session's whole cost rather than the attempt's.
  resumedUsd?: number
  policy: Flow["policy"]
  signal: AbortSignal
}

// Input leaves out cache reads and writes, so a cache hit rate means the same for every provider.
export type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number }

// What every provider reports the same way, so the canvas, fl0 runs, budgets and traces don't care which ran.
// costUsd is what this attempt added; sessionUsd is its session's running total, set only when resuming one whose provider reports such a total.
// A failed cause is agent:<why>: error_during_execution, error_max_turns, error_max_budget_usd, usage_limit, not_configured, tool_denied, protected.
export type RunnerResult =
  | { kind: "finished"; output: unknown; costUsd: number; sessionId?: string; sessionUsd?: number; tokens?: Tokens }
  // resetsAt is when a usage limit lifts, on agent:usage_limit when the provider said; oneModel, that its other models still work.
  | { kind: "failed"; reason: string; cause: string; costUsd?: number; sessionId?: string; sessionUsd?: number; tokens?: Tokens; resetsAt?: Date; oneModel?: true }

// One LLM behind an agent node: start yields log entries as the agent works, then returns how it ended.
export interface AgentRunner {
  start(request: RunnerRequest): AsyncGenerator<NodeLogEntry, RunnerResult>
}

export type Runners = Partial<Record<ProviderId, AgentRunner>>

// Hands each log entry on and returns the runner's result.
export async function drain(run: AsyncGenerator<NodeLogEntry, RunnerResult>, log?: (entry: NodeLogEntry) => void): Promise<RunnerResult> {
  for (;;) {
    const step = await run.next()
    if (step.done) return step.value
    log?.(step.value)
  }
}

export const notConfigured = (reason: string): RunnerResult => ({ kind: "failed", reason, cause: "agent:not_configured" })
