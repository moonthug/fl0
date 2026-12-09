import type { Flow, FlowNode } from "@fl0/graph"
import type { Stamped, RunEvent } from "./events.ts"
import type { TemplateData } from "./executor.ts"

type Of<K extends RunEvent["kind"]> = Stamped<Extract<RunEvent, { kind: K }>>

// A run's state, folded from its events. Rebuilt after every step, so a restart resumes the same way.
export class RunState {
  constructor(
    readonly flow: Flow,
    readonly runId: string,
    private readonly events: Stamped[],
  ) {}

  get trigger(): unknown {
    return this.ofKind("run.started")[0]?.trigger
  }

  get finished(): boolean {
    return this.ofKind("run.finished").length > 0
  }

  get spentUsd(): number {
    return this.ofKind("node.finished").reduce((sum, e) => sum + e.costUsd, 0)
  }

  data(): TemplateData {
    const nodes: TemplateData["nodes"] = {}
    for (const e of this.ofKind("node.finished")) nodes[e.nodeId] = { output: e.output }

    return { run: { id: this.runId }, trigger: this.trigger, nodes }
  }

  traversals(edgeId: string): number {
    return this.ofKind("edge.taken").filter(e => e.edgeId === edgeId).length
  }

  ready(): FlowNode[] {
    return this.flow.nodes.filter(node => this.isReady(node))
  }

  private isReady(node: FlowNode): boolean {
    const mine = this.events.filter(e => "nodeId" in e && e.nodeId === node.id)
    const last = mine.at(-1)
    if (last?.kind === "node.started" || last?.kind === "node.waiting") return false

    if (node.type === "trigger") return mine.length === 0

    const lastStart = mine.filter(e => e.kind === "node.started").at(-1)?.seq ?? 0
    const incoming = this.flow.edges.filter(e => e.to === node.id)
    const pending = new Set(
      this.ofKind("edge.taken")
        .filter(e => e.seq > lastStart && incoming.some(edge => edge.id === e.edgeId))
        .map(e => e.edgeId),
    )

    return node.join === "all" ? incoming.every(e => pending.has(e.id)) : pending.size > 0
  }

  private ofKind<K extends RunEvent["kind"]>(kind: K): Of<K>[] {
    return this.events.filter((e): e is Of<K> => e.kind === kind)
  }
}
