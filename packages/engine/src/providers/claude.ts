import { query as sdkQuery, type Options, type SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import type { NodeLogEntry } from "../executor.ts"
import { Guard } from "../guard.ts"
import { signalsHook } from "../process-signals.ts"
import { Transcript } from "../executors/transcript.ts"
import { ReadScope } from "../read-scope.ts"
import { withWorkspaceNote } from "../workspaces/note.ts"
import type { AgentRunner, RunnerRequest, RunnerResult, Tokens } from "./runner.ts"
import { isClaudeLimit, resetIn, usageLimit } from "./usage-limit.ts"

type ResultMessage = Extract<SDKMessage, { type: "result" }>
type RateLimit = Extract<SDKMessage, { type: "rate_limit_event" }>["rate_limit_info"]

export type QueryFn = (params: { prompt: string; options?: Options }) => AsyncIterable<SDKMessage>

export type ClaudeRunnerOptions = { query?: QueryFn; libraryDir?: string }

// One Claude Agent SDK query per agent node, on the user's Claude Code login.
export class ClaudeRunner implements AgentRunner {
  private readonly query: QueryFn

  constructor(private readonly options: ClaudeRunnerOptions = {}) {
    this.query = options.query ?? sdkQuery
  }

  async *start(req: RunnerRequest): AsyncGenerator<NodeLogEntry, RunnerResult> {
    const abortController = new AbortController()
    const abort = () => abortController.abort()
    req.signal.addEventListener("abort", abort, { once: true })

    try {
      const messages = this.query({ prompt: await withWorkspaceNote(req), options: this.sdkOptions(req, abortController) })
      const transcript = new Transcript()
      let limit: RateLimit | undefined
      for await (const message of messages) {
        if (message.type === "rate_limit_event") limit = message.rate_limit_info
        yield* transcript.entries(message)
        if (message.type === "system" && message.subtype === "init") {
          const unloaded = req.skills.filter(s => !message.skills.includes(s.sdkName)).map(s => s.name)
          if (unloaded.length) {
            abortController.abort()

            return { kind: "failed", reason: `skills did not load: ${unloaded.join(", ")}`, cause: "agent" }
          }
        }

        if (message.type === "result") return result(message, req.resumedUsd, limit)
      }

      return { kind: "failed", reason: "the agent ended without a result", cause: "agent" }
    } finally {
      req.signal.removeEventListener("abort", abort)
    }
  }

  private hooks(req: RunnerRequest): Options["hooks"] {
    const guard = new Guard(req.policy, req.cwd, { shared: req.shared })
    const pre = [signalsHook(req.cwd, {}, { shared: req.shared }), guard.hook(), new ReadScope(req.cwd).hook()]

    return req.shared ? { PreToolUse: pre } : { PreToolUse: pre, PostToolUse: [guard.afterBash()] }
  }

  private sdkOptions(req: RunnerRequest, abortController: AbortController): Options {
    const usesLibrary = req.skills.some(s => s.source === "library")

    return {
      cwd: req.cwd,
      model: req.model,
      maxTurns: req.maxTurns,
      maxBudgetUsd: req.budgetUsd,
      // Headless: anything outside the node's tools is denied rather than asked about.
      permissionMode: "dontAsk",
      allowedTools: req.tools,
      // Project settings only, so the user's own skills and plugins stay out of the run.
      settingSources: ["project"],
      // A background task outlives the agent's turn, and its finish notice would answer the next resume of this session in its place.
      // Through settings, not env, so a wrapped query's own env (telemetry) stays as it is.
      settings: { env: { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" } },
      skills: req.skills.map(s => s.sdkName),
      plugins: usesLibrary && this.options.libraryDir ? [{ type: "local", path: this.options.libraryDir }] : [],
      outputFormat: { type: "json_schema", schema: req.output },
      hooks: this.hooks(req),
      abortController,
      ...(req.resume ? { resume: req.resume } : {}),
    }
  }
}

function result(message: ResultMessage, resumedUsd?: number, limit?: RateLimit): RunnerResult {
  const tokens = tokensOf(message.usage)
  const base = { ...costOf(message.total_cost_usd, resumedUsd), sessionId: message.session_id, ...(tokens && { tokens }) }

  const limited = limitOf(message, limit)
  if (limited) return { ...limited, ...base }
  if (message.subtype !== "success") return { kind: "failed", reason: `agent stopped: ${message.subtype}`, cause: `agent:${message.subtype}`, ...base }
  if (message.structured_output === undefined) {
    // Claude Code reports a refusal such as a missing login as a "success" whose text is the only clue.
    const said = typeof message.result === "string" ? message.result.trim().slice(0, 300) : ""

    return { kind: "failed", reason: said ? `agent returned no structured output: ${said}` : "agent returned no structured output", cause: "agent", ...base }
  }

  return { kind: "finished", output: message.structured_output, ...base }
}

// The usage limit that ended the query, if one did: Claude Code reports it as a "success" whose text says so, and its rate limit event carries the exact reset.
export function limitOf(message: ResultMessage, limit?: RateLimit): Extract<RunnerResult, { kind: "failed" }> | undefined {
  if (message.subtype === "success" && message.structured_output !== undefined) return undefined
  const said = message.subtype === "success" && typeof message.result === "string" ? message.result.trim().slice(0, 300) : ""
  const rejected = limit?.status === "rejected" ? limit : undefined
  const ended = message.subtype === "success" || message.subtype === "error_during_execution"
  if (!isClaudeLimit(said) && !(rejected && ended)) return undefined
  const at = rejected?.resetsAt

  // Such as the weekly Opus limit, which leaves the other models going.
  const oneModel = /^seven_day_(opus|sonnet)$/.test(rejected?.rateLimitType ?? "") || /your (weekly )?(opus|sonnet|haiku|fable)\b.* limit/i.test(said)

  // The event counts in seconds.
  return { ...usageLimit(said || "the Claude usage limit was reached", at ? new Date(at * 1000) : resetIn(said)), ...(oneModel && { oneModel: true as const }) }
}

// Two sums of the same calls can differ in their last digits, which mustn't read as a total that started again.
const ROUNDING_USD = 1e-6

// total_cost_usd carries on from a resumed session's earlier attempts, so what they came to is taken off.
function costOf(totalUsd: number, resumedUsd?: number): { costUsd: number; sessionUsd?: number } {
  if (!resumedUsd) return { costUsd: totalUsd }
  // A crash can report zero, but the transcript keeps its total for the next resume.
  if (!totalUsd) return { costUsd: 0, sessionUsd: resumedUsd }

  // Below where it was, the total started again, so all of it is new.
  const startedAgain = totalUsd < resumedUsd - ROUNDING_USD

  return { costUsd: startedAgain ? totalUsd : Math.max(0, totalUsd - resumedUsd), sessionUsd: totalUsd }
}

// The result's usage already totals every turn of the query, so the assistant messages' own usage isn't added again.
function tokensOf(usage: Partial<ResultMessage["usage"]> | undefined): Tokens | undefined {
  if (!usage) return undefined

  return { input: usage.input_tokens ?? 0, output: usage.output_tokens ?? 0, cacheRead: usage.cache_read_input_tokens ?? 0, cacheWrite: usage.cache_creation_input_tokens ?? 0 }
}
