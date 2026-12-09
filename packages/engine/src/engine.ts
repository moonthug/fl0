import { randomUUID } from "node:crypto"
import jsonata from "jsonata"
import type { Flow, FlowNode } from "@fl0/graph"
import type { EventLog, RunStatus } from "./events.ts"
import type { Executors, NodeResult } from "./executor.ts"
import { RunState } from "./state.ts"

export type RunOutcome = { status: RunStatus | "waiting"; reason?: string }

export interface EngineOptions {
  log: EventLog
  executors: Executors
  workspace: string
}

export class Engine {
  private readonly flows = new Map<string, Flow>()

  constructor(private readonly options: EngineOptions) {}

  start(flow: Flow, trigger: unknown): string {
    const runId = randomUUID()
    this.flows.set(runId, flow)
    this.options.log.append({ kind: "run.started", runId, flowId: flow.id, flowVersion: flow.version, trigger })

    return runId
  }

  async run(runId: string, signal: AbortSignal = new AbortController().signal): Promise<RunOutcome> {
    const flow = this.flows.get(runId)
    if (!flow) throw new Error(`unknown run ${runId}`)

    for (;;) {
      const state = this.state(flow, runId)
      const node = state.ready()[0]

      if (signal.aborted) return this.finish(runId, "stopped", "aborted")
      if (!node) return this.finish(runId, "succeeded")
      if (state.spentUsd >= flow.policy.budgetUsd) {
        return this.finish(runId, "stopped", `run budget of $${flow.policy.budgetUsd} spent`)
      }

      const outcome = await this.step(flow, state, node, signal)
      if (outcome) return outcome
    }
  }

  private async step(flow: Flow, state: RunState, node: FlowNode, signal: AbortSignal): Promise<RunOutcome | undefined> {
    const { log } = this.options
    const runId = state.runId
    log.append({ kind: "node.started", runId, nodeId: node.id })

    const result = await this.execute(node, state, signal)

    if (result.kind === "failed") {
      log.append({ kind: "node.failed", runId, nodeId: node.id, reason: result.reason, costUsd: result.costUsd, skills: result.skills })

      return this.finish(runId, "failed", `${node.id}: ${result.reason}`)
    }

    if (result.kind === "waiting") {
      log.append({ kind: "node.waiting", runId, nodeId: node.id, until: result.until.toISOString() })

      return { status: "waiting", reason: `${node.id} is waiting until ${result.until.toISOString()}` }
    }

    log.append({ kind: "node.finished", runId, nodeId: node.id, output: result.output, costUsd: result.costUsd ?? 0, sessionId: result.sessionId, skills: result.skills })

    return this.follow(flow, runId, node, result.output)
  }

  private async execute(node: FlowNode, state: RunState, signal: AbortSignal): Promise<NodeResult> {
    const executor = this.options.executors[node.type] as { run: (...args: unknown[]) => Promise<NodeResult> } | undefined
    if (!executor) return { kind: "failed", reason: `no executor for ${node.type} nodes yet` }

    try {
      const ctx = { runId: state.runId, data: state.data(), workspace: this.options.workspace, session: state.sessionOf(node.id) }

      return await executor.run(node, ctx, signal)
    } catch (err) {
      return { kind: "failed", reason: (err as Error).message }
    }
  }

  // Takes every outgoing edge whose condition holds and whose limit isn't reached.
  private async follow(flow: Flow, runId: string, node: FlowNode, output: unknown): Promise<RunOutcome | undefined> {
    const state = this.state(flow, runId)
    const data = { ...state.data(), output }
    const outgoing = flow.edges.filter(e => e.from === node.id)
    const exhausted: string[] = []
    let taken = 0

    for (const edge of outgoing) {
      if (edge.when && !(await jsonata(edge.when).evaluate(data))) continue

      const traversal = state.traversals(edge.id) + 1
      if (edge.maxTraversals !== undefined && traversal > edge.maxTraversals) {
        exhausted.push(`${edge.id} reached its limit of ${edge.maxTraversals}`)
        continue
      }

      this.options.log.append({ kind: "edge.taken", runId, edgeId: edge.id, traversal })
      taken++
    }

    if (outgoing.length === 0 || taken > 0) return undefined

    const reason = exhausted.length ? exhausted.join("; ") : `no edge out of ${node.id} matched`

    return this.finish(runId, "stuck", reason)
  }

  private state(flow: Flow, runId: string): RunState {
    return new RunState(flow, runId, this.options.log.read(runId))
  }

  private finish(runId: string, status: RunStatus, reason?: string): RunOutcome {
    this.options.log.append({ kind: "run.finished", runId, status, reason })

    return { status, reason }
  }
}
