import jsonata from "jsonata"
import { commandOf, OTHERWISE, type SwitchCase } from "@fl0/graph"
import type { Executor, Executors, NodeResult, RunContext } from "../executor.ts"
import { runCommand } from "./command.ts"
import { humanExecutor } from "./human.ts"

export const triggerExecutor: Executor<"trigger"> = {
  run: async (_node, ctx) => ({ kind: "finished", output: ctx.data.trigger }),
}

export const scriptExecutor: Executor<"script"> = {
  run: async (node, ctx, signal) => {
    const { noExit, ...output } = await runCommand(commandOf(node), node.timeoutSec, ctx, signal)
    // Killed because its Run was stopped, not a script that failed: the run loop records the stop.
    if (signal.aborted) return stopped(signal)
    const ran = noExit ? { reusable: false as const } : {}

    return output.exitCode === 0
      ? { kind: "finished", output, ...ran }
      : { kind: "failed", reason: `exited ${output.exitCode}: ${output.stdout.slice(-500)}`, cause: "script", ...ran }
  },
}

// A gate never fails its node: the exit code is its output, and the edges decide.
export const gateExecutor: Executor<"gate"> = {
  run: async (node, ctx, signal) => {
    const { noExit, ...output } = await runCommand(commandOf(node), node.timeoutSec, ctx, signal)

    return signal.aborted ? stopped(signal) : { kind: "finished", output, ...(noExit && { reusable: false as const }) }
  },
}

const stopped = (signal: AbortSignal): NodeResult => ({ kind: "failed", reason: typeof signal.reason === "string" ? signal.reason : "stopped", cause: "script", reusable: false })

export const decisionExecutor: Executor<"decision"> = {
  run: async (node, ctx) => {
    if (node.mode === "switch") return { kind: "finished", output: await choose(node.cases ?? [], ctx) }
    if (node.mode !== "expr" || !node.expr) return { kind: "failed", reason: "judge decisions need the agent executor", cause: "decision" }

    return { kind: "finished", output: (await jsonata(node.expr).evaluate(ctx.data)) ?? null }
  },
}

// True as JSONata sees it, so an empty list or object is false.
export const truthy = async (output: unknown): Promise<boolean> => (await jsonata("$boolean(output)").evaluate({ output })) === true

// The first case that holds, or otherwise. A case whose Edges are all at their limit is passed over, so a loop that has had its tries moves on;
// when that case held, its first Edge is given as `spent`, for the engine to record, so a retry goes on from this Decision.
async function choose(cases: readonly SwitchCase[], ctx: RunContext): Promise<{ choice: string; spent?: string }> {
  const taken = (edgeId: string) => ctx.data.edges?.[edgeId]?.traversals ?? 0
  let spent: string | undefined

  for (const { id, when } of cases) {
    const edges = (ctx.edges ?? []).filter(e => e.from.port === id)
    const atLimit = edges.length > 0 && edges.every(e => e.maxTraversals !== undefined && taken(e.id) >= e.maxTraversals)
    if (atLimit) {
      // Only whether it would have held is asked; a case passed over can't change the route, even by failing to evaluate.
      if (!spent && (await holds(when, ctx).catch(() => false))) spent = edges[0]!.id
      continue
    }
    if (await holds(when, ctx)) return { choice: id, ...(spent && { spent }) }
  }

  return { choice: OTHERWISE, ...(spent && { spent }) }
}

const holds = async (when: string, ctx: RunContext): Promise<boolean> => truthy(await jsonata(when).evaluate(ctx.data))

export const basicExecutors: Executors = {
  trigger: triggerExecutor,
  script: scriptExecutor,
  gate: gateExecutor,
  decision: decisionExecutor,
  human: humanExecutor,
}
