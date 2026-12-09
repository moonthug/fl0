import { query as sdkQuery, type Options, type SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import { renderTemplate } from "@fl0/graph"
import type { Executor, NodeResult, RunContext } from "../executor.ts"

type AgentNode = Parameters<Executor<"agent">["run"]>[0]

export type QueryFn = (params: { prompt: string; options?: Options }) => AsyncIterable<SDKMessage>

// One Claude Agent SDK query per agent node, on the user's Claude Code login.
export class AgentExecutor implements Executor<"agent"> {
  constructor(private readonly query: QueryFn = sdkQuery) {}

  async run(node: AgentNode, ctx: RunContext, signal: AbortSignal): Promise<NodeResult> {
    const abortController = new AbortController()
    signal.addEventListener("abort", () => abortController.abort(), { once: true })

    const messages = this.query({
      prompt: renderTemplate(node.prompt, ctx.data),
      options: this.options(node, ctx, abortController),
    })

    for await (const message of messages) {
      if (message.type === "result") return this.result(message)
    }

    return { kind: "failed", reason: "the agent ended without a result" }
  }

  private options(node: AgentNode, ctx: RunContext, abortController: AbortController): Options {
    const resume = node.session === "resume" ? ctx.session : undefined

    return {
      cwd: ctx.workspace,
      model: node.model,
      maxTurns: node.maxTurns,
      maxBudgetUsd: node.budgetUsd,
      // Headless: anything outside the node's tools is denied rather than asked about.
      permissionMode: "dontAsk",
      allowedTools: node.tools,
      settingSources: ["project"],
      skills: node.skills,
      outputFormat: { type: "json_schema", schema: node.output },
      abortController,
      ...(resume ? { resume } : {}),
    }
  }

  private result(message: Extract<SDKMessage, { type: "result" }>): NodeResult {
    const costUsd = message.total_cost_usd

    if (message.subtype !== "success") return { kind: "failed", reason: `agent stopped: ${message.subtype}`, costUsd }
    if (message.structured_output === undefined) return { kind: "failed", reason: "agent returned no structured output", costUsd }

    return { kind: "finished", output: message.structured_output, costUsd, sessionId: message.session_id }
  }
}
