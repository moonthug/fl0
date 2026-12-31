import jsonata from "jsonata"
import { checkSubflowInput, isSubflow, manualInputs, renderTemplate, templateOf, typedValue, type Flow } from "@fl0/graph"
import type { EventLog, RunEvent, RunParent, Stamped } from "../events.ts"
import type { Executor, NodeResult, SubflowChildStatus } from "../executor.ts"
import type { Engine, RunOutcome } from "../engine.ts"
import { RunState } from "../state.ts"

export interface SubflowExecutorOptions {
  // Looks a Flow up by id; undefined when there is none, or it isn't valid.
  // `left` is a child Run to go on with, which needs the graph it started on: its version, and its hash when it has one.
  flows: (id: string, left?: { runId: string; version: number; hash?: string }) => Flow | undefined | Promise<Flow | undefined>
  // The hash a child Run's run.started names its graph by; without it, child Runs name none.
  hashOf?: (flow: Flow) => string
  // Asked for at each run, since the engine is built from its executors.
  engine: () => Pick<Engine, "start" | "run" | "stop" | "adopt" | "knows">
  // Where the child Runs' Events are read back from, for their results.
  log: EventLog
  // Called as each child Run starts, by the process driving its parent, so a stop asked of the child reaches it; done() once it ends. A throw fails the Node, the child not run.
  drive?: (childRunId: string) => { signal: AbortSignal; done: () => void } | undefined
}

type Started = Extract<RunEvent, { kind: "run.started" }>
type Finished = Extract<RunEvent, { kind: "run.finished" }>
type Left = Pick<Started, "runId" | "flowVersion" | "flowHash">

// What a subflow node outputs for one child Run: `output` is each of the child's nodes' outputs, by node id, or a Subflow's declared outputs by key.
export type ChildResult = { runId: string; status: "succeeded"; output: Record<string, unknown> }

// One item's entry when the node has toleratedFailures: its child's result, or why it failed.
export type SubflowItem = ChildResult | { runId: string; status: "failed"; failure: string }

// What a subflow node with `each` and toleratedFailures outputs: every item's entry in item order, and how many failed and succeeded.
export type SubflowItems = { items: SubflowItem[]; failed: number; succeeded: number }

// How one child Run went: its result, or the reason the node fails.
type Outcome = { costUsd: number } & ({ result: ChildResult } | { runId: string; reason: string; cause?: string })

// How many of `count` children may fail: a whole number, or a share of them rounded down.
export function toleratedOf(tolerated: number | string, count: number): number {
  return typeof tolerated === "number" ? tolerated : Math.floor((count * parseInt(tolerated, 10)) / 100)
}

// A value that is one whole {{…}} keeps its type, so a number or an object reaches the child as itself.
const WHOLE = /^\{\{\s*([^}]+?)\s*\}\}$/

// The Events that end one run of a node; a node let go mid-run leaves none.
const SETTLED = new Set<RunEvent["kind"]>(["node.finished", "node.failed", "node.retrying"])

function renderValue(text: string, context: Record<string, unknown>): unknown {
  const path = WHOLE.exec(text)?.[1]
  if (!path) return renderTemplate(text, context)

  return path.split(".").reduce<unknown>((at, key) => (at as Record<string, unknown> | undefined)?.[key], context) ?? null
}

// The Flow with no more budget than leftUsd; a reserve the smaller budget can't hold goes back to the default.
function within(flow: Flow, leftUsd: number): Flow {
  if (flow.policy.budgetUsd <= leftUsd) return flow
  const { reserveUsd, ...policy } = flow.policy

  return { ...flow, policy: { ...policy, budgetUsd: leftUsd, ...(reserveUsd !== undefined && reserveUsd < leftUsd && { reserveUsd }) } }
}

// Runs a subflow node as child Runs of another Flow: one, or one per item of `each`, started in order and `concurrency` at a time.
export class SubflowExecutor implements Executor<"subflow"> {
  constructor(private readonly options: SubflowExecutorOptions) {}

  async run(...[node, ctx, signal]: Parameters<Executor<"subflow">["run"]>): Promise<NodeResult> {
    const failed = (reason: string, costUsd?: number, cause = "subflow"): NodeResult => ({ kind: "failed", cause, reason, ...(costUsd && { costUsd }) })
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

    // The child Runs this run of the node started before its Run was let go: they are gone on with, not started again.
    const visit = this.options.log.read(ctx.runId).filter(e => "nodeId" in e && e.nodeId === node.id && SETTLED.has(e.kind)).length
    const left = this.options.log.children(ctx.runId).filter(c => c.parent?.nodeId === node.id && c.parent.visit === visit)

    const list = items ?? [undefined]
    const count = list.length
    const width = items ? Math.max(1, Math.min(node.concurrency ?? 1, count)) : 1
    // Children side by side in one shared workspace would overwrite each other's files; fl0 validate says so too, but a Flow can run without it.
    if (width > 1 && flow.workspace.type === "inherit") return failed(`"${node.flow}" works in its parent's workspace, so its child Runs can't go side by side`)

    const allowed = items && node.toleratedFailures !== undefined ? toleratedOf(node.toleratedFailures, count) : undefined
    const entries: SubflowItem[] = []
    let costUsd = 0
    // The budgets of the children still going, which their cost replaces once they end.
    let heldUsd = 0
    let going = 0
    // Workers waiting for a child to end, to see whether the money it held comes back.
    const wake: (() => void)[] = []
    let failures = 0
    // The first reason the node ends early: once set, no more children start and those still going are stopped.
    let ended: NodeResult | undefined
    const halt = new AbortController()
    const childSignal = AbortSignal.any([signal, halt.signal])
    const end = (result: NodeResult) => {
      if (ended) return
      ended = result
      halt.abort(`stopped: its subflow node ${node.id} failed`)
    }

    // With `each`, each child's start and end go in the node's log, so the canvas can count them and link to each.
    const report = (index: number, runId: string, status: SubflowChildStatus) => {
      // A Subflow's node output is its declared outputs, so its child Run's id is kept in the log even without each.
      if (items || isSubflow(flow)) ctx.log?.({ kind: "child", index, total: count, runId, status })
    }

    // Children that finished before an earlier engine let this Run go count first, so new ones start knowing what they spent and how they went.
    const waiting: number[] = []
    const finished: [number, Outcome][] = []
    for (let index = 0; index < count; index++) {
      const was = left.findLast(c => c.parent?.index === index)
      const done = was && this.ended(flow, was.runId)
      if (done) finished.push([index, done])
      else waiting.push(index)
    }

    const one = async (index: number): Promise<void> => {
      const item = list[index]
      const was = left.findLast(c => c.parent?.index === index)
      // Money a child still going holds may come back when it ends, so the node waits for that before saying its children spent it.
      while (ctx.remainingUsd - costUsd - heldUsd <= 0 && going > 0 && !ended) await new Promise<void>(resolve => wake.push(resolve))
      if (ended || signal.aborted) return
      // Child Runs spend the parent's money, so together they get what the parent had left for this node and no more:
      // what isn't spent or held by a child still going is shared between the slots that may start one alongside this.
      const freeUsd = ctx.remainingUsd - costUsd - heldUsd
      const leftUsd = freeUsd / Math.max(1, Math.min(width - going, count - index))
      if (freeUsd <= 0) return end({ kind: "failed", cause: "run:budget", reason: `child run ${index + 1} of ${count} not started: its child Runs have spent the $${ctx.remainingUsd.toFixed(2)} this node had left of the run budget`, costUsd })

      heldUsd += leftUsd
      going++
      let child: Outcome
      try {
        const version = was ? await this.options.flows(node.flow, { runId: was.runId, version: was.flowVersion, ...(was.flowHash && { hash: was.flowHash }) }) : flow
        if (!version) return end(failed(`no Flow "${node.flow}" v${was!.flowVersion} to go on with child run ${was!.runId}`, costUsd))
        // The node may have ended, or its Run been let go, while the version was looked up.
        if (ended || signal.aborted) return

        const context = items ? { ...ctx.data, item, index } : ctx.data
        const input = templateOf(node, "input")
        const trigger = input
          ? Object.fromEntries(Object.entries(input).map(([key, text]) => [key, renderValue(text, context)]))
          // A Subflow takes only its declared inputs, so it never inherits the parent's trigger.
          : items ? item : isSubflow(version) ? {} : ctx.data.trigger
        let given = trigger
        if (isSubflow(version)) {
          const checked = checkSubflowInput(trigger, manualInputs(version))
          if ("error" in checked) return end(failed(`"${node.flow}" ${checked.error}`, costUsd, "subflow:input"))
          given = checked.trigger
        }
        // Hashed before the budget is cut, so it names the graph as the history keeps it.
        const hash = this.options.hashOf?.(version)
        child = await this.child(within(version, leftUsd), given, { runId: ctx.runId, nodeId: node.id, index, visit }, childSignal, was?.runId, hash, runId => report(index, runId, "running"))
      } finally {
        heldUsd -= leftUsd
        going--
        wake.splice(0).forEach(resolve => resolve())
      }
      settle(index, child)
    }

    // Takes in how one child went: its cost, its entry, and whether the node can go on.
    const settle = (index: number, child: Outcome) => {
      costUsd += child.costUsd
      if ("result" in child) {
        entries[index] = child.result
        return report(index, child.result.runId, "succeeded")
      }
      report(index, child.runId, ended || signal.aborted ? "stopped" : "failed")
      // Stopped because the node already ended, or let go with its parent: not one of the list's failures.
      if (ended || signal.aborted) return end(failed(child.reason, costUsd, child.cause))
      failures++
      entries[index] = { status: "failed", runId: child.runId, failure: child.reason }
      if (allowed === undefined) return end(failed(child.reason, costUsd, child.cause))
      if (failures > allowed) end(failed(`${failures} of ${count} child runs failed, more than the ${node.toleratedFailures} tolerated; the last: ${child.reason}`, costUsd))
    }

    for (const [index, outcome] of finished) settle(index, outcome)

    let next = 0
    const worker = async () => {
      while (!ended && !signal.aborted && next < waiting.length) {
        const index = waiting[next++]!
        try {
          await one(index)
        } catch (err) {
          // A child that breaks stops the others too, and every worker is waited for, so none is left going or uncounted.
          end(failed(`child run ${index + 1} of ${count}: ${err instanceof Error ? err.message : String(err)}`, costUsd))
        }
      }
    }
    await Promise.all(Array.from({ length: width }, worker))

    // Children an earlier engine left going that none here picked up before the node failed: stopped, since no later run of the node will.
    if (ended && !signal.aborted) {
      for (const index of waiting) {
        const was = left.findLast(c => c.parent?.index === index)
        const stopped = was && (await this.stopLeft(flow, was, `stopped: its subflow node ${node.id} failed`))
        if (!stopped) continue
        costUsd += stopped.costUsd
        report(index, was.runId, "stopped")
      }
    }

    // A child's cost is added as it ends, so the failure carries what every child spent, including those stopped after it.
    if (ended) return ended.kind === "failed" ? { ...ended, ...(costUsd && { costUsd }) } : ended
    // Let go with its Run before every item ran: the next engine goes on from what the log holds.
    if (signal.aborted) return failed(`let go after ${entries.filter(Boolean).length} of ${count} child runs`, costUsd)
    const results = entries.filter((e): e is ChildResult => e.status === "succeeded")
    // A Subflow's declared outputs are the node's output, so the parent reads nodes.<id>.output.<key>.
    if (allowed === undefined) return { kind: "finished", output: items ? results : isSubflow(flow) ? results[0]?.output : results[0], costUsd }

    const output: SubflowItems = { items: entries, failed: failures, succeeded: results.length }

    return { kind: "finished", output, costUsd }
  }

  // Runs one child Run to its end, starting it unless an earlier engine left it; one that doesn't succeed comes back as the reason the node fails.
  private async child(flow: Flow, trigger: unknown, parent: RunParent, signal: AbortSignal, leftRunId?: string, flowHash?: string, started?: (runId: string) => void): Promise<Outcome> {
    const engine = this.options.engine()
    const runId = leftRunId ?? engine.start(flow, trigger, { parent, flowHash })
    started?.(runId)
    if (!engine.knows(runId)) engine.adopt(flow, runId)
    const driven = this.options.drive?.(runId)
    let status: RunOutcome["status"], reason: string | undefined
    try {
      ;({ status, reason } = await engine.run(runId, driven ? AbortSignal.any([signal, driven.signal]) : signal))
      // Nothing would answer a child left waiting once its node has failed, so it is stopped.
      if (status === "waiting") await engine.stop(runId, "a subflow's child Run can't wait on a person")
    } finally {
      driven?.done()
    }

    const called = `child run ${runId} of "${flow.id}"`
    const costUsd = new RunState(flow, runId, this.options.log.read(runId)).spentUsd
    if (status === "waiting") return { costUsd, runId, reason: `${called} is waiting: ${reason}` }
    // Let go with its parent, it stays running in the log for this node's next run to go on with.
    if (status === "let-go") return { costUsd, runId, reason: `${called} was let go` }

    return this.ended(flow, runId)!
  }

  // Stops a child Run an earlier engine left going, and says what it spent; undefined when it has already finished.
  private async stopLeft(flow: Flow, was: Left, why: string): Promise<Outcome | undefined> {
    if (this.ended(flow, was.runId)) return undefined
    const engine = this.options.engine()
    // Stopping needs a graph only to find the child's open questions, so today's does when its own version is gone.
    const version = (await this.options.flows(flow.id, { runId: was.runId, version: was.flowVersion, ...(was.flowHash && { hash: was.flowHash }) })) ?? flow
    if (!engine.knows(was.runId)) engine.adopt(version, was.runId)
    await engine.stop(was.runId, why)

    return this.ended(version, was.runId)
  }

  // How a finished child Run went; undefined while it hasn't finished.
  private ended(flow: Flow, runId: string): Outcome | undefined {
    const events = this.options.log.read(runId)
    const finished = events.find((e): e is Stamped<Finished> => e.kind === "run.finished")
    if (!finished) return undefined

    const state = new RunState(flow, runId, events)
    const costUsd = state.spentUsd
    const { status, reason } = finished
    if (status !== "succeeded") return { costUsd, runId, reason: `child run ${runId} of "${flow.id}" ${status}${reason ? `: ${reason}` : ""}` }

    const data = state.data()
    const output = Object.fromEntries(Object.entries(data.nodes).map(([id, n]) => [id, n.output]))
    if (!isSubflow(flow)) return { costUsd, result: { runId, status, output } }

    // A Subflow gives back only what it declares, each as its declared type.
    const declared: Record<string, unknown> = {}
    for (const { key, type, value } of flow.outputs ?? []) {
      const typed = typedValue(renderValue(value, data as unknown as Record<string, unknown>), type)
      if ("error" in typed) return { costUsd, runId, cause: "subflow:output", reason: `child run ${runId} of "${flow.id}": output ${key} ${typed.error}` }
      declared[key] = typed.value
    }

    return { costUsd, result: { runId, status, output: declared } }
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
