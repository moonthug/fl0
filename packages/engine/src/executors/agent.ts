import { query as sdkQuery, type Options, type SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import { renderTemplate } from "@fl0/graph"
import type { Executor, NodeResult, NodeSkill, RunContext } from "../executor.ts"
import { Guard } from "../guard.ts"
import { Transcript } from "./transcript.ts"
import type { ResolvedSkill, SkillLibrary } from "../skills.ts"

type AgentNode = Parameters<Executor<"agent">["run"]>[0]
type ResultMessage = Extract<SDKMessage, { type: "result" }>

export type QueryFn = (params: { prompt: string; options?: Options }) => AsyncIterable<SDKMessage>

export interface AgentExecutorOptions {
  library: SkillLibrary
  query?: QueryFn
}

// One Claude Agent SDK query per agent node, on the user's Claude Code login.
export class AgentExecutor implements Executor<"agent"> {
  private readonly query: QueryFn

  constructor(private readonly options: AgentExecutorOptions) {
    this.query = options.query ?? sdkQuery
  }

  async run(node: AgentNode, ctx: RunContext, signal: AbortSignal): Promise<NodeResult> {
    const { skills, missing } = this.options.library.resolve(node.skills, ctx.workspace)
    if (missing.length) return { kind: "failed", reason: `unknown skills: ${missing.join(", ")}`, cause: "agent" }

    const recorded: NodeSkill[] = skills.map(({ name, source, hash }) => ({ name, source, hash }))
    const abortController = new AbortController()
    signal.addEventListener("abort", () => abortController.abort(), { once: true })

    const messages = this.query({
      prompt: renderTemplate(node.prompt, ctx.data),
      options: this.sdkOptions(node, ctx, skills, abortController),
    })

    const transcript = new Transcript()
    for await (const message of messages) {
      if (ctx.log) for (const entry of transcript.entries(message)) ctx.log(entry)
      if (message.type === "system" && message.subtype === "init") {
        const unloaded = skills.filter(s => !message.skills.includes(s.sdkName)).map(s => s.name)
        if (unloaded.length) {
          abortController.abort()

          return { kind: "failed", reason: `skills did not load: ${unloaded.join(", ")}`, cause: "agent", skills: recorded }
        }
      }

      if (message.type === "result") return { ...this.result(message, node, ctx), skills: recorded }
    }

    return { kind: "failed", reason: "the agent ended without a result", cause: "agent", skills: recorded }
  }

  private sdkOptions(node: AgentNode, ctx: RunContext, skills: ResolvedSkill[], abortController: AbortController): Options {
    const resume = ctx.resumeSession ?? (node.session === "resume" ? ctx.session : undefined)
    const usesLibrary = skills.some(s => s.source === "library")

    return {
      cwd: ctx.workspace,
      model: this.model(node, ctx),
      maxTurns: node.maxTurns,
      // The SDK caps one call; the run's total is fl0's to enforce, so a node never gets more than the run has left.
      maxBudgetUsd: Math.min(node.budgetUsd, ctx.remainingUsd),
      // Headless: anything outside the node's tools is denied rather than asked about.
      permissionMode: "dontAsk",
      allowedTools: node.tools,
      // Project settings only, so the user's own skills and plugins stay out of the run.
      settingSources: ["project"],
      // A background task outlives the agent's turn, and its finish notice would answer the next resume of this session in its place.
      // Through settings, not env, so a wrapped query's own env (telemetry) stays as it is.
      settings: { env: { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" } },
      skills: skills.map(s => s.sdkName),
      plugins: usesLibrary ? [{ type: "local", path: this.options.library.dir }] : [],
      outputFormat: { type: "json_schema", schema: node.output },
      hooks: { PreToolUse: [new Guard(ctx.policy, ctx.workspace).hook()] },
      abortController,
      ...(resume ? { resume } : {}),
    }
  }

  // A templated model can pick itself from an earlier node's output; one that renders empty falls back to the default model.
  private model(node: AgentNode, ctx: RunContext): string | undefined {
    const model = node.model && renderTemplate(node.model, ctx.data).trim()

    return model || undefined
  }

  private result(message: ResultMessage, node: AgentNode, ctx: RunContext): Exclude<NodeResult, { kind: "waiting" }> {
    const costUsd = message.total_cost_usd

    if (message.subtype === "error_max_budget_usd" && ctx.remainingUsd < node.budgetUsd) {
      const left = `$${ctx.remainingUsd.toFixed(2)}`

      return { kind: "failed", reason: `agent stopped: the run budget of $${ctx.policy.budgetUsd} ran out (${left} was left when it started)`, cause: `agent:${message.subtype}`, costUsd, sessionId: message.session_id }
    }
    if (message.subtype !== "success") return { kind: "failed", reason: `agent stopped: ${message.subtype}`, cause: `agent:${message.subtype}`, costUsd, sessionId: message.session_id }
    if (message.structured_output === undefined) {
      // Claude Code reports a refusal such as a missing login as a "success" whose text is the only clue.
      const said = typeof message.result === "string" ? message.result.trim().slice(0, 300) : ""

      return { kind: "failed", reason: said ? `agent returned no structured output: ${said}` : "agent returned no structured output", cause: "agent", costUsd, sessionId: message.session_id }
    }

    return { kind: "finished", output: message.structured_output, costUsd, sessionId: message.session_id }
  }
}
