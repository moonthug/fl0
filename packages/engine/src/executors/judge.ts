import { query as sdkQuery, type Options } from "@anthropic-ai/claude-agent-sdk"
import { PORTS, renderTemplate, templateOf } from "@fl0/graph"
import type { Executor, NodeResult, RunContext } from "../executor.ts"
import { decisionExecutor } from "./basic.ts"
import { limitOf, type QueryFn } from "../providers/claude.ts"
import { Transcript } from "./transcript.ts"

type DecisionNode = Parameters<Executor<"decision">["run"]>[0]
type Choice = { port: string; labels: string[] }

// A judge picks one of two Ports against a rubric, so the smallest model does: it is cheap and quick.
export const JUDGE_MODEL = "claude-haiku-5-5"

export interface JudgeExecutorOptions {
  query?: QueryFn
}

// Serves every decision: an expr one is evaluated as before, a judge one asks a small model to pick a Port against its rubric.
export class JudgeExecutor implements Executor<"decision"> {
  private readonly query: QueryFn

  constructor(options: JudgeExecutorOptions = {}) {
    this.query = options.query ?? sdkQuery
  }

  async run(node: DecisionNode, ctx: RunContext, signal: AbortSignal): Promise<NodeResult> {
    if (node.mode !== "judge") return decisionExecutor.run(node, ctx, signal)
    const rubric = templateOf(node, "rubric")
    if (!rubric?.trim()) return { kind: "failed", reason: "a judge decision needs a rubric to choose by", cause: "decision" }

    const choices = choicesOf(ctx)
    if (!choices.length) return { kind: "failed", reason: "a judge decision needs an Edge out to choose", cause: "decision" }

    const abortController = new AbortController()
    signal.addEventListener("abort", () => abortController.abort(), { once: true })
    const messages = this.query({ prompt: promptOf(rubric, ctx, choices), options: sdkOptions(ctx, choices, abortController) })

    const transcript = new Transcript()
    let limit: Parameters<typeof limitOf>[1]
    for await (const message of messages) {
      if (message.type === "rate_limit_event") limit = message.rate_limit_info
      if (ctx.log) for (const entry of transcript.entries(message)) ctx.log(entry)
      if (message.type !== "result") continue

      const costUsd = message.total_cost_usd
      const limited = limitOf(message, limit)
      if (limited) return { ...limited, costUsd }
      if (message.subtype !== "success") return { kind: "failed", reason: `judge stopped: ${message.subtype}`, cause: `agent:${message.subtype}`, costUsd }

      const { choice, reasoning } = (message.structured_output ?? {}) as { choice?: unknown; reasoning?: unknown }
      if (message.structured_output === undefined) {
        // Claude Code reports a refusal such as a missing login as a "success" whose text is the only clue.
        const said = typeof message.result === "string" ? message.result.trim().slice(0, 300) : ""

        return { kind: "failed", reason: said ? `judge returned no structured output: ${said}` : "judge returned no structured output", cause: "decision", costUsd }
      }
      // The schema should hold the model to the choices; this keeps a stray answer from routing the Run anyway.
      if (!choices.some(c => c.port === choice)) return { kind: "failed", reason: `judge chose ${JSON.stringify(choice)}, not one of ${choices.map(c => c.port).join(", ")}`, cause: "decision", costUsd }

      return { kind: "finished", output: { choice, reasoning: typeof reasoning === "string" ? reasoning : "" }, costUsd }
    }

    return { kind: "failed", reason: "the judge ended without a result", cause: "decision" }
  }
}

// The decision's Ports that have an Edge out, in Port order, each with its Edges' labels to say where it leads.
function choicesOf(ctx: RunContext): Choice[] {
  const edges = ctx.edges ?? []

  return PORTS.decision
    .map(port => ({ port: port.id, edges: edges.filter(e => e.from.port === port.id) }))
    .filter(c => c.edges.length)
    .map(c => ({ port: c.port, labels: c.edges.flatMap(e => (e.label?.trim() ? [e.label.trim()] : [])) }))
}

function promptOf(rubric: string, ctx: RunContext, choices: Choice[]): string {
  const { trigger, nodes } = ctx.data

  return [
    "Choose one of the choices below by this rubric, and give your reasoning in a sentence or two.",
    `Rubric:\n${renderTemplate(rubric, ctx.data)}`,
    `What the run has so far:\n${JSON.stringify({ trigger, nodes }, null, 2)}`,
    `Choices:\n${choices.map(c => `- ${c.port}${c.labels.length ? `: ${c.labels.join(", ")}` : ""}`).join("\n")}`,
  ].join("\n\n")
}

function sdkOptions(ctx: RunContext, choices: Choice[], abortController: AbortController): Options {
  return {
    cwd: ctx.workspace,
    model: JUDGE_MODEL,
    // One turn to answer and a couple spare, as structured output can take a turn of its own.
    maxTurns: 3,
    // The engine only starts a judge with minNodeUsd left, so that is the most one is given.
    maxBudgetUsd: Math.min(ctx.policy.minNodeUsd, ctx.remainingUsd),
    // A judge reads what it is given and picks: no tools, and none of the user's or project's settings.
    permissionMode: "dontAsk",
    allowedTools: [],
    settingSources: [],
    outputFormat: {
      type: "json_schema",
      schema: {
        type: "object",
        properties: { choice: { enum: choices.map(c => c.port) }, reasoning: { type: "string" } },
        required: ["choice", "reasoning"],
        additionalProperties: false,
      },
    },
    abortController,
  }
}
