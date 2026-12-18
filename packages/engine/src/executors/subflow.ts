import jsonata from "jsonata"
import { renderTemplate, type Flow } from "@fl0/graph"
import type { Engine } from "../engine.ts"
import type { EventLog, RunEvent, Stamped } from "../events.ts"
import type { Executor, NodeResult } from "../executor.ts"
import { RunState } from "../state.ts"

export interface SubflowExecutorOptions {
  // Looks a Flow up by id; undefined when there is none, or it isn't valid.
  flows: (id: string) => Flow | undefined | Promise<Flow | undefined>
  // Asked for at each run, since the engine is built from its executors.
  engine: () => Pick<Engine, "start" | "run" | "stop">
  // Where the child Runs' Events are read back from, for their results.
  log: EventLog
}

type Started = Extract<RunEvent, { kind: "run.started" }>

// What a subflow node outputs for one child Run: `output` is each of the child's nodes' outputs, by node id.
export type ChildResult = { runId: string; status: "succeeded"; output: Record<string, unknown> }

// A value that is one whole {{…}} keeps its type, so a number or an object reaches the child as itself.
const WHOLE = /^\{\{\s*([^}]+?)\s*\}\}$/

function renderValue(text: string, context: Record<string, unknown>): unknown {
  const path = WHOLE.exec(text)?.[1]
  if (!path) return renderTemplate(text, context)

  return path.split(".").reduce<unknown>((at, key) => (at as Record<string, unknown> | undefined)?.[key], context) ?? null
}

// Runs a subflow node as child Runs of another Flow: one, or one per item of `each`, in order and one at a time.
export class SubflowExecutor implements Executor<"subflow"> {
  constructor(private readonly options: SubflowExecutorOptions) {}

  async run(...[node, ctx, signal]: Parameters<Executor<"subflow">["run"]>): Promise<NodeResult> {
    const failed = (reason: string, costUsd?: number): NodeResult => ({ kind: "failed", cause: "subflow", reason, ...(costUsd && { costUsd }) })
    // A Flow inside itself would start child Runs without end.
    if (this.lineage(ctx.runId).includes(node.flow)) return failed(`Flow "${node.flow}" would run inside itself`)

    const flow = await this.options.flows(node.flow)
    if (!flow) return failed(`no Flow "${node.flow}"`)

    let items: unknown[] | undefined
    if (node.each !== undefined) {
      const list: unknown = await jsonata(node.each).evaluate(ctx.data)
      if (!Array.isArray(list)) return failed(`each (${node.each}) is not a list`)
      items = [...list]
    }

    const results: ChildResult[] = []
    let costUsd = 0
    for (const [index, item] of (items ?? [undefined]).entries()) {
      const context = items ? { ...ctx.data, item, index } : ctx.data
      const trigger = node.input
        ? Object.fromEntries(Object.entries(node.input).map(([key, text]) => [key, renderValue(text, context)]))
        : items ? item : ctx.data.trigger
      const child = await this.child(flow, trigger, { runId: ctx.runId, nodeId: node.id }, signal)
      costUsd += child.costUsd
      if ("reason" in child) return failed(child.reason, costUsd)
      results.push(child.result)
    }

    return { kind: "finished", output: items ? results : results[0], costUsd }
  }

  // Runs one child Run to its end; one that doesn't succeed comes back as the reason the node fails.
  private async child(flow: Flow, trigger: unknown, parent: { runId: string; nodeId: string }, signal: AbortSignal): Promise<{ costUsd: number } & ({ result: ChildResult } | { reason: string })> {
    const engine = this.options.engine()
    const runId = engine.start(flow, trigger, parent)
    const { status, reason } = await engine.run(runId, signal)
    // Nothing would answer a child left waiting once its node has failed, so it is stopped.
    if (status === "waiting") await engine.stop(runId, "a subflow's child Run can't wait on a person")

    const state = new RunState(flow, runId, this.options.log.read(runId))
    const costUsd = state.spentUsd
    const called = `child run ${runId} of "${flow.id}"`
    if (status === "waiting") return { costUsd, reason: `${called} is waiting: ${reason}` }
    if (status !== "succeeded") return { costUsd, reason: `${called} ${status === "let-go" ? "was let go" : status}${reason ? `: ${reason}` : ""}` }

    const output = Object.fromEntries(Object.entries(state.data().nodes).map(([id, n]) => [id, n.output]))

    return { costUsd, result: { runId, status, output } }
  }

  // The Flow ids of this Run and of every Run above it, read from each one's run.started.
  private lineage(runId: string): string[] {
    const ids: string[] = []
    for (let at: string | undefined = runId; at; ) {
      const started: Started | undefined = this.options.log.read(at).find((e): e is Stamped<Started> => e.kind === "run.started")
      if (!started) break
      ids.push(started.flowId)
      at = started.parent?.runId
    }

    return ids
  }
}
