import { randomUUID } from "node:crypto"
import jsonata from "jsonata"
import { commandOf, DEFAULT_PROVIDER, editedFields, isFailure, maskSecrets, migrateFlow, PORTS, renderTemplate, RUN_SOURCE, templateOf, type Flow, type FlowEdge, type FlowNode, type HumanAnswer, type NodeType, type PortSource, type RetryPolicy } from "@fl0/graph"
import { isCacheHit, type CacheQuery, type EventLog, type NodeLimits, type RunParent, type RunStatus, type Stack } from "./events.ts"
import type { Ask, Executors, NodeLogEntry, NodeResult, RunContext } from "./executor.ts"
import { truthy } from "./executors/basic.ts"
import { commandArgv, fl0Env } from "./executors/command.ts"
import { uiChannel, type ChannelRegistry } from "./executors/human.ts"
import { nodeInput } from "./node-input.ts"
import { sessionTotalOf } from "./session-cost.ts"
import { USAGE_LIMIT } from "./providers/usage-limit.ts"
import { AgentSlots } from "./slots.ts"
import { RunState, endOf, failureKindOf, limitReason, noCacheIn, workspaceOf } from "./state.ts"
import type { Workspace, Workspaces } from "./workspaces.ts"
import { ProtectedCommits } from "./protected-commits.ts"
import { treeKey } from "./tree-cache.ts"

// "let-go" is a run its engine stopped driving without finishing it: it stays running in the log for the next engine.
export type RunOutcome = { status: RunStatus | "waiting" | "let-go"; reason?: string }

// The abort reason of a process that stops but leaves its runs to be resumed, as fl0 serve does on a stop signal.
export class LetGo extends Error {}

// key names the store Node visit that asks, so its next attempt finds this retry instead of making another.
// noCache: every `cache: "tree"` Node runs its command from here on, reusing nothing.
export type RetryRequest = { from?: string; by: string; key?: string; limits?: { budgetUsd?: number; nodes?: Record<string, NodeLimits> }; noCache?: boolean }

// Whether a finished Run can be retried, from which Node by default, and how many Nodes it keeps; `needs` is what it lacks, as more budget.
// limitEdge is the Edge whose maxTraversals stopped the Run, when one did; spentEdge the loop Edge that ran out before the Run ended failed, whose Decision it goes on from.
export type Retryable = { ok: true; from: string; kept: number; limitEdge?: string; spentEdge?: string } | { ok: false; reason: string; from?: string; kept?: number; needs?: "budget"; limitEdge?: string; spentEdge?: string }

// A retry going on, `done` once the Run ends again; or why it was refused, with nothing logged.
export type Retried =
  | { kind: "retrying"; runId: string; from: string; kept: number; limitEdge?: string; spentEdge?: string; budget: { before: number; after: number }; spentUsd: number; done: Promise<RunOutcome> }
  | { kind: "refused"; reason: string }

// Thrown by answer() when the node isn't waiting for one, so the server can answer 409.
export class NotWaitingError extends Error {}

export interface EngineOptions {
  log: EventLog
  executors: Executors
  workspaces: Workspaces
  // Waits between retries; tests pass one that returns at once.
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  // The clock a wait for a usage limit's reset is measured by, so tests can set it.
  now?: () => number
  // Runs each executor call inside a scope, such as the node's tracing span; the engine itself knows nothing of tracing.
  nodeScope?: (runId: string, nodeId: string) => NodeScope
  // Where human nodes ask, for listening for answers and closing questions; the same registry the human executor asks on.
  channels?: ChannelRegistry
  // Masks secrets in what node.started records of an attempt's input; defaults to maskSecrets with no configured values.
  mask?: (text: string) => string
  // The folder's agent slots, shared with every other Engine the process drives; none means no folder-wide limit.
  slots?: AgentSlots
}

// Where an answer came from, who gave it, and the seq of the node.waiting it answers (left out, the wait current when answer() is called).
export type AnswerSource = { channel?: string; by?: string; wait?: number }

export type NodeScope = <T>(fn: () => T) => T

// What a Node's result does to the whole run, finishing it or taking its error edge. The loop applies it once the Nodes running beside it have stopped.
// One that is `sparing` lets those Nodes finish first, as a run out of budget does.
type Ending = (() => Promise<RunOutcome | undefined>) & { sparing?: true }

// How long a usage limit is waited for when its provider didn't say when it resets.
const UNKNOWN_RESET_MS = 60 * 60_000
// The least such a wait lasts, so a limit said to have reset already isn't asked about in a tight loop.
const LEAST_WAIT_MS = 60_000
// A timer stands still while the machine sleeps, so a long wait looks at the clock this often.
const CLOCK_CHECK_MS = 60_000

// A Run this engine is looping over: what it has going, which of that waits for a time, and whether its log says it waits.
type Live = { running: ReadonlyMap<string, unknown>; paused: Map<string, number>; waiting: boolean; signal: AbortSignal; parent?: RunParent }

// Resolves after ms, or as soon as the signal aborts, so a stopped run doesn't sit out its backoff.
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>(resolve => {
    if (signal.aborted) return resolve()
    const timer = setTimeout(done, ms)
    function done() {
      clearTimeout(timer)
      signal.removeEventListener("abort", done)
      resolve()
    }
    signal.addEventListener("abort", done, { once: true })
  })

export interface StartOptions {
  // Set for a child Run, by the subflow node that starts it.
  parent?: RunParent
  // Given by the caller, which keeps the history.
  flowHash?: string
  // Marks a Run started by hand while its Flow's triggers are switched off (ADR 0023).
  whileOff?: boolean
  // Every `cache: "tree"` Node runs its command, reusing nothing, as `fl0 run --no-cache` asks.
  noCache?: boolean
}

export class Engine {
  private readonly flows = new Map<string, Flow>()
  private readonly queues = new Map<string, Promise<unknown>>()
  // One pool of agent slots per top Run, sized by its maxAgents, so the agents in its child Runs count against it too.
  private readonly families = new Map<string, AgentSlots>()
  private readonly live = new Map<string, Live>()

  constructor(private readonly options: EngineOptions) {}

  start(flow: Flow, trigger: unknown, { parent, flowHash, whileOff, noCache }: StartOptions = {}): string {
    const runId = randomUUID()
    const title = renderTemplate(flow.runTitle ?? "", { trigger, run: { id: runId } }).trim()
    this.flows.set(runId, current(flow))
    this.options.log.append({ kind: "run.started", runId, flowId: flow.id, flowVersion: flow.version, ...(flowHash && { flowHash }), trigger, ...(title && { title }), ...(parent && { parent }), ...(whileOff && { startedWhileOff: true as const }), ...(noCache && { noCache: true as const }) })

    return runId
  }

  // Gives a run started by an earlier engine its Flow again, as after a restart, so it can be answered, timed out or run on.
  adopt(flow: Flow, runId: string) {
    this.flows.set(runId, current(flow))
  }

  knows(runId: string): boolean {
    return this.flows.has(runId)
  }

  async run(runId: string, signal: AbortSignal = new AbortController().signal): Promise<RunOutcome> {
    const flow = this.flowOf(runId)

    return this.serial(runId, () => this.drive(flow, runId, signal))
  }

  // Whether the Run can be retried as it stands, or with the limits given.
  retryable(runId: string, { from, limits }: Omit<RetryRequest, "by"> = {}): Retryable {
    const flow = this.flows.get(runId)
    if (!flow) return { ok: false, reason: `run ${short(runId)}: the Flow version it started on can't be found` }

    return retryableOf(this.state(flow, runId), { from, limits })
  }

  // Reopens a finished Run that didn't succeed and drives it on from `from` (ADR 0015): its limits first, then run.retried.
  // A removed workspace is opened again before anything else is logged, so a retry that can't have one is refused, not left half done.
  async retry(runId: string, request: RetryRequest, signal: AbortSignal = new AbortController().signal): Promise<Retried> {
    type Begun = Exclude<Retried, { kind: "retrying" }> | Omit<Extract<Retried, { kind: "retrying" }>, "done">
    const begun = await this.serial(runId, async (): Promise<Begun> => {
      const can = this.retryable(runId, request)
      if (!can.ok) return { kind: "refused", reason: can.reason }
      const flow = this.flowOf(runId)
      const before = this.state(flow, runId)
      if (!before.workspace || before.workspaceInherited) {
        try {
          await this.open(flow, runId)
        } catch (err) {
          return { kind: "refused", reason: `run ${short(runId)}: its workspace can't be opened again: ${(err as Error).message}` }
        }
      }

      const { limits, by, key, noCache } = request
      if (limits && (limits.budgetUsd !== undefined || Object.keys(limits.nodes ?? {}).length)) this.options.log.append({ kind: "run.limits", runId, ...limits, by })
      this.options.log.append({ kind: "run.retried", runId, from: can.from, by, ...(key && { key }), ...(noCache && { noCache: true as const }) })

      return { kind: "retrying", runId, from: can.from, kept: can.kept, ...(can.limitEdge && { limitEdge: can.limitEdge }), ...(can.spentEdge && { spentEdge: can.spentEdge }), budget: { before: before.budgetUsd, after: this.state(flow, runId).budgetUsd }, spentUsd: before.spentUsd }
    })
    if (begun.kind === "refused") return begun

    return { ...begun, done: this.run(runId, signal) }
  }

  waiting(runId: string): ReturnType<RunState["waiting"]> {
    return this.state(this.flowOf(runId), runId).waiting()
  }

  // The seq of the node.waiting a Node waits on now, for an answer to name the wait it is for.
  waitOf(runId: string, nodeId: string): number | undefined {
    return this.state(this.flowOf(runId), runId).waitOf(nodeId)
  }

  // Answers a waiting node: its output is { answer, channel, by }, and a form's adds edited, its other channels are closed, and the run goes on from it.
  // The first answer wins: a later one finds the node no longer waiting, or waiting again on a later visit, which it wasn't given for.
  async answer(runId: string, nodeId: string, answer: HumanAnswer, signal: AbortSignal = new AbortController().signal, { channel = "ui", by = "someone", wait }: AnswerSource = {}): Promise<RunOutcome> {
    const flow = this.flowOf(runId)
    // Read before queueing, so an answer held up behind a long drive still belongs to the wait it was given for.
    const given = wait ?? this.state(flow, runId).waitOf(nodeId)

    return this.serial(runId, async () => {
      const state = this.state(flow, runId)
      const waiting = state.waiting().find(w => w.nodeId === nodeId)
      // An answer given when nothing waited answers no wait, so a wait that appears meanwhile isn't its to take.
      if (!waiting || given === undefined || state.waitOf(nodeId) !== given) throw new NotWaitingError(`${nodeId} is not waiting in run ${runId}`)

      return this.drive(flow, runId, signal, async () => {
        this.options.log.append({ kind: "node.answered", runId, nodeId, answer, channel, by })
        this.closeAsks(runId, nodeId, waiting.asks.filter(a => a.channel !== channel), `Answered on ${channel} by ${by}: ${typeof answer === "string" ? answer : JSON.stringify(answer)}`)

        return this.answered(flow, runId, nodeId, { answer, channel, by })
      })
    })
  }

  // Nobody answered in time: the node takes its timeout port's edges, or else fails with cause "timeout". Does nothing once it's answered.
  async timeout(runId: string, nodeId: string, signal: AbortSignal = new AbortController().signal): Promise<RunOutcome | undefined> {
    const flow = this.flowOf(runId)
    // A timer armed for one wait mustn't time out a later visit's.
    const given = this.state(flow, runId).waitOf(nodeId)

    return this.serial(runId, async () => {
      const state = this.state(flow, runId)
      const waiting = state.waiting().find(w => w.nodeId === nodeId)
      if (!waiting || given === undefined || state.waitOf(nodeId) !== given) return undefined
      const node = flow.nodes.find(n => n.id === nodeId)!
      const reason = `no answer within ${node.type === "human" ? node.timeoutMin : "?"} min`

      return this.drive(flow, runId, signal, async () => {
        this.options.log.append({ kind: "node.timed-out", runId, nodeId, reason, port: "timeout" })
        this.closeAsks(runId, nodeId, waiting.asks, "No answer in time")

        return this.timedOut(flow, runId, nodeId, reason)
      })
    })
  }

  // What follows node.answered: the node finishes with the answer as its output, and its edges are taken.
  private async answered(flow: Flow, runId: string, nodeId: string, answered: { answer: HumanAnswer; channel?: string; by?: string }): Promise<RunOutcome | undefined> {
    const node = flow.nodes.find(n => n.id === nodeId)!
    // A form's answer is compared with the values it was asked with, rendered then, so a replay lists the same edits.
    const asked = this.options.log.read(runId).findLast(e => e.kind === "node.waiting" && e.nodeId === nodeId)
    const options = asked?.kind === "node.waiting" ? asked.options : undefined
    const output = options?.kind === "form" ? { ...answered, edited: editedFields(options, answered.answer) } : answered
    const port = await portOfResult(node, output)
    this.options.log.append({ kind: "node.finished", runId, nodeId, output, costUsd: 0, port })

    return (await this.follow(flow, runId, node, output, port))?.()
  }

  // What follows node.timed-out: the timeout port's edges, or else the node's failure.
  private async timedOut(flow: Flow, runId: string, nodeId: string, reason: string): Promise<RunOutcome | undefined> {
    const { taken, exhausted } = await this.take(flow, runId, edgesOn(flow, nodeId, "timeout"), { reason, kind: "timeout" })
    if (taken > 0) return undefined
    // Out of timeout edges is a limit reached, as in follow(), not a plain timeout.
    if (exhausted.length) return this.failOver(flow, runId, "stuck", [`${nodeId}: ${reason}`, ...exhausted].join("; "), "run:max_traversals")

    this.options.log.append({ kind: "node.failed", runId, nodeId, reason, cause: "timeout" })

    return this.fail(flow, runId, `${nodeId}: ${reason}`, "timeout")
  }

  // Does what a node's logged result still owes, for a run whose engine ended between the two.
  private async settle(flow: Flow, runId: string, owed: ReturnType<RunState["unsettled"]>[number]): Promise<RunOutcome | undefined> {
    const node = flow.nodes.find(n => n.id === owed.nodeId)!
    if (owed.kind === "node.finished") return (await this.follow(flow, runId, node, owed.output, owed.port))?.()
    if (owed.kind === "node.answered") return this.answered(flow, runId, node.id, { answer: owed.answer, channel: owed.channel, by: owed.by })
    if (owed.kind === "node.timed-out") return this.timedOut(flow, runId, node.id, owed.reason)

    return this.fail(flow, runId, `${node.id}: ${owed.reason}`, owed.cause ?? failureKindOf(node.type))
  }

  // Stops a run no loop is driving, as one waiting on people: its questions close, it finishes stopped and its workspace closes. Does nothing once it has finished.
  async stop(runId: string, reason: string): Promise<RunOutcome | undefined> {
    const flow = this.flowOf(runId)

    return this.serial(runId, async () => {
      if (endOf(this.options.log.read(runId))) return undefined
      for (const w of this.state(flow, runId).waiting()) this.closeAsks(runId, w.nodeId, w.asks, reason)
      const stopped = new AbortController()
      stopped.abort(reason)

      return this.drive(flow, runId, stopped.signal, async () => this.finish(runId, "stopped", reason))
    })
  }

  // Listens on every channel a waiting node asked on; each answer goes to answer(), and its outcome to `outcome`. Returns how to stop.
  listen(runId: string, nodeId: string, outcome: (result: Promise<RunOutcome>) => void = () => {}, signal: AbortSignal = new AbortController().signal): () => void {
    const waiting = this.waiting(runId).find(w => w.nodeId === nodeId)
    if (!waiting) return () => {}
    const wait = this.state(this.flowOf(runId), runId).waitOf(nodeId)
    const byChannel = new Map<string, unknown[]>()
    for (const ask of waiting.asks) byChannel.set(ask.channel, [...(byChannel.get(ask.channel) ?? []), ask.ref])

    const stops = [...byChannel].map(([type, refs]) => {
      const channel = this.channels[type]
      if (!channel) return () => {}

      return channel.listen(refs, (_ref, answer, by) => {
        const result = this.answer(runId, nodeId, answer, signal, { channel: type, by, wait })
        // Whoever gets the outcome handles a refusal; without one, a late answer is simply dropped.
        result.catch(() => {})
        outcome(result)
      })
    })

    return () => stops.forEach(stop => stop())
  }

  private get channels(): ChannelRegistry {
    return this.options.channels ?? { ui: uiChannel }
  }

  // Closes a question on each channel, best effort and in the background: the node is already settled, so a slow or hanging channel holds nothing up.
  // A channel that can't close is recorded on the run and nothing more.
  private closeAsks(runId: string, nodeId: string, asks: Ask[], note: string) {
    void Promise.all(asks.map(async ({ channel, ref }) => {
      try {
        const def = this.channels[channel]
        if (!def) throw new Error(`no channel "${channel}"`)
        await def.close(ref, note)
      } catch (err) {
        this.options.log.append({ kind: "channel.failed", runId, nodeId, channel, reason: `close: ${(err as Error).message}` })
      }
    }))
  }

  // Opens the run's workspace, takes a first step if given, then runs until the run finishes or waits.
  private async drive(flow: Flow, runId: string, signal: AbortSignal, first?: () => Promise<RunOutcome | undefined>): Promise<RunOutcome> {
    let workspace: Workspace
    try {
      workspace = await this.open(flow, runId)
    } catch (err) {
      return this.finish(runId, "failed", `no workspace: ${(err as Error).message}`)
    }

    const outcome = (first && (await first())) || (await this.loop(flow, runId, signal))
    if (outcome.status !== "waiting" && outcome.status !== "let-go" && !this.state(flow, runId).workspaceInherited) await this.close(runId, workspace)

    return outcome
  }

  // One thing at a time per run, so an answer can't race the loop or a timeout.
  private serial<T>(runId: string, fn: () => Promise<T>): Promise<T> {
    const next = (this.queues.get(runId) ?? Promise.resolve()).then(fn, fn)
    const settled = next.catch(() => {})
    this.queues.set(runId, settled)
    settled.then(() => this.queues.get(runId) === settled && this.queues.delete(runId))

    return next
  }

  protected flowOf(runId: string): Flow {
    const flow = this.flows.get(runId)
    if (!flow) throw new Error(`unknown run ${runId}`)

    return flow
  }

  // Whether all a Run has going here is waiting for a time, as for a usage limit's reset, so it can be let go without losing work.
  paused(runId: string): boolean {
    return this.live.get(runId)?.waiting ?? false
  }

  private async loop(flow: Flow, runId: string, signal: AbortSignal): Promise<RunOutcome> {
    const running = new Map<string, Promise<{ nodeId: string; ending?: Ending }>>()
    const { parent } = this.state(flow, runId)
    this.live.set(runId, { running, paused: new Map(), waiting: false, signal, parent })
    try {
      return await this.rounds(flow, runId, signal, running)
    } finally {
      this.live.delete(runId)
      if (parent) this.review(parent.runId)
    }
  }

  // Says in the log when a Run starts or stops only waiting for a time, and then looks at its parent, whose subflow Node waits with it (ADR 0036).
  private review(runId: string) {
    const at = this.live.get(runId)
    // Stopped or let go: what ends the Run, or the engine that takes it on, says how it is now.
    if (!at || at.signal.aborted) return
    const waits = [...at.running.keys()].map(nodeId => this.pausedUntil(runId, at, nodeId))
    const until = waits.length && waits.every(w => w !== undefined) ? Math.min(...(waits as number[])) : undefined
    if ((until !== undefined) === at.waiting) return

    at.waiting = until !== undefined
    const asked = at.waiting ? this.waiting(runId).map(w => w.nodeId) : []
    this.options.log.append(until !== undefined ? { kind: "run.waiting", runId, nodeIds: [...asked, ...at.running.keys()], until: new Date(until).toISOString() } : { kind: "run.resumed", runId })
    if (at.parent) this.review(at.parent.runId)
  }

  // When a running Node's wait ends: its own, or the first of its child Runs' when every one going is waiting; undefined while it works.
  private pausedUntil(runId: string, at: Live, nodeId: string): number | undefined {
    const own = at.paused.get(nodeId)
    if (own !== undefined) return own
    const children = [...this.live].filter(([, c]) => c.parent?.runId === runId && c.parent.nodeId === nodeId)
    if (!children.length || !children.every(([, c]) => c.waiting)) return undefined

    return Math.min(...children.flatMap(([id, c]) => [...c.running.keys()].map(n => this.pausedUntil(id, c, n)!)))
  }

  // Waits out a usage limit's reset before the Node holds a slot, from the log's own time, so a restart waits only what is left. False when the Run ended or was let go meanwhile.
  private async waitOut(runId: string, paused: NonNullable<ReturnType<RunState["pausedOn"]>>, signal: AbortSignal): Promise<boolean> {
    const { log, now = Date.now } = this.options
    const { nodeId } = paused
    const until = Date.parse(paused.until)
    const at = this.live.get(runId)
    at?.paused.set(nodeId, until)
    for (let left = until - now(); left > 0 && !signal.aborted; left = until - now()) await (this.options.sleep ?? sleep)(Math.min(left, CLOCK_CHECK_MS), signal)
    at?.paused.delete(nodeId)
    if (signal.aborted) {
      // Let go, its last event stays the wait, which the next engine takes up; ended, the attempt is its one failure, already paid for.
      if (!(signal.reason instanceof LetGo)) log.append({ kind: "node.failed", runId, nodeId, reason: paused.reason, cause: paused.cause })

      return false
    }
    this.review(runId)

    return true
  }

  // Starts every ready Node and waits for whichever settles first, so branches run side by side (ADR 0013).
  private async rounds(flow: Flow, runId: string, signal: AbortSignal, running: Map<string, Promise<{ nodeId: string; ending?: Ending }>>): Promise<RunOutcome> {
    let siblings = new AbortController()
    // Waits for the running Nodes' last events, stopping them first if given why, so nothing is logged after what ends the run.
    const drain = async (why?: string) => {
      if (why) siblings.abort(why)
      await Promise.all(running.values())
      running.clear()
      siblings = new AbortController()
    }

    for (;;) {
      // The caller's signal has stopped the running Nodes already; their events come before the run's.
      if (signal.aborted) await drain()
      const state = this.state(flow, runId)
      const over = state.failedOver

      // Let go, the run is left as it is, unfinished, for the engine that resumes it.
      if (signal.reason instanceof LetGo) return { status: "let-go", reason: signal.reason.message }
      if (signal.aborted) return this.finish(runId, "stopped", typeof signal.reason === "string" ? signal.reason : "aborted")
      // A finished node with no edges on its port owes nothing: its branch ends there. A running Node settles its own result.
      const owed = state.unsettled().find(e => !running.has(e.nodeId) && (e.kind !== "node.finished" || (e.port !== undefined && edgesOn(flow, e.nodeId, e.port).length > 0)))
      if (owed) {
        await drain()
        const outcome = await this.settle(flow, runId, owed)
        if (outcome) return outcome
        continue
      }

      // A Node this loop is running has node.started as its last event, which reads as ready.
      const ready = state.ready().filter(n => !running.has(n.id))
      // The fallback path runs past the budget, so what stopped the run can't also stop its fallback.
      let short = !over && ready.length > 0 && state.spentUsd >= state.budgetUsd ? `run budget of $${state.budgetUsd} spent` : undefined
      // One waiting for a usage limit's reset isn't working, so it takes no other agent's place; slotted() keeps the cap once it goes on.
      let agents = [...running.keys()].filter(id => flow.nodes.find(n => n.id === id)?.type === "agent" && !this.live.get(runId)?.paused.has(id)).length
      const all = AbortSignal.any([signal, siblings.signal])

      // Nodes started together are each offered the same remainder; the reserve is there for the overshoot.
      for (const node of short ? [] : ready) {
        short = over ? undefined : Engine.tooLittleFor(node, state)
        if (short) break
        // A stored version from before maxAgents reaches the engine unparsed, so the default is given here too.
        if (node.type === "agent" && !state.pausedOn(node.id) && agents++ >= (flow.policy.maxAgents ?? 2)) continue

        const ended = (ending?: Ending) => ({ nodeId: node.id, ending })
        running.set(node.id, this.slotted(flow, state, node, all).then(ended, (err: unknown) => ended(() => Promise.reject(err))))
      }

      if (running.size === 0) {
        // Out of budget stops the run only once the Nodes already running have finished.
        if (short) {
          const outcome = await this.failOver(flow, runId, "stopped", short, "run:budget")
          if (outcome) return outcome
          continue
        }

        const waiting = state.waiting()
        // Reaching an End finishes the Run: a Node still waiting on another branch is closed, as stop() closes it, not left to keep it open.
        const end = waiting.length ? state.endReached() : undefined
        for (const w of end ? waiting : []) this.closeAsks(runId, w.nodeId, w.asks, `Run ended at ${end}`)
        if (waiting.length && !end) {
          this.options.log.append({ kind: "run.waiting", runId, nodeIds: waiting.map(w => w.nodeId) })

          return { status: "waiting", reason: waiting.map(w => `${w.nodeId} is waiting until ${w.until}`).join("; ") }
        }

        if (over) return this.finish(runId, over.status, over.reason)
        const failed = state.failedEnds()[0]

        return failed ? this.finish(runId, "failed", failed.reason ?? `${failed.nodeId} ended failed`) : this.finish(runId, "succeeded")
      }

      this.review(runId)
      const { nodeId, ending } = await Promise.race(running.values())
      running.delete(nodeId)
      if (!ending) continue

      // The first Node to end the run decides how; what its siblings would have done to the run is dropped with their work.
      await drain(ending.sparing ? undefined : `${nodeId} ended the run`)
      // Stopped or let go meanwhile: the top of the loop says so, and a result left unsettled is the next engine's.
      if (signal.aborted) continue
      const outcome = await ending()
      if (outcome) return outcome
    }
  }

  // Steps an agent Node once it holds a slot of its Run's family and of the folder, so the wait comes before node.started and no limit of the Node's counts it.
  private async slotted(flow: Flow, state: RunState, node: FlowNode, signal: AbortSignal): Promise<Ending | undefined> {
    const { slots, log } = this.options
    const paused = state.pausedOn(node.id)
    if (paused && !(await this.waitOut(state.runId, paused, signal))) return undefined
    if (node.type !== "agent") return this.step(flow, paused ? this.state(flow, state.runId) : state, node, signal, paused)
    const holder = { runId: state.runId, flowId: flow.id, nodeId: node.id, provider: node.provider ?? "claude" }
    const root = this.rootOf(state.runId)
    const family = this.family(root)
    const releases: (() => void)[] = []
    const release = () => {
      releases.forEach(r => r())
      if (family.idle()) this.families.delete(root)
    }
    for (const pool of slots ? [family, slots] : [family]) {
      let held = pool.tryAcquire(holder)
      if (!held) {
        const holders = pool.holders().map(({ runId, flowId, nodeId }) => ({ runId, flowId, nodeId }))
        log.append({ kind: "node.queued", runId: state.runId, nodeId: node.id, provider: holder.provider, holders })
        try {
          held = await pool.acquire(holder, signal)
        } catch {
          // Stopped or let go while queued: nothing started, so the next engine queues it again.
          release()
          return undefined
        }
      }
      releases.push(held)
    }
    // Nodes ahead may have spent the budget while this one waited; the loop sees the same and fails the Run over once they're done.
    const now = signal.aborted ? state : this.state(flow, state.runId)
    if (!now.failedOver && (now.spentUsd >= now.budgetUsd || Engine.tooLittleFor(node, now))) {
      release()
      return undefined
    }
    try {
      return await this.step(flow, now, node, signal, paused)
    } finally {
      release()
    }
  }

  // The agent slots a top Run shares with its child Runs; a Run started on its own is its own family.
  // Sized once from the Flow's maxAgents, as the loop's own cap is: run.limits can't change maxAgents on a going Run.
  private family(root: string): AgentSlots {
    let pool = this.families.get(root)
    if (!pool) {
      // A stored version from before maxAgents reaches the engine unparsed, so the default is given here too.
      pool = new AgentSlots({ max: this.flows.get(root)?.policy.maxAgents ?? 2 })
      this.families.set(root, pool)
    }

    return pool
  }

  // Whether this Run or any Run above it was started or retried with noCache, so --no-cache reaches the Nodes of its child Runs too.
  private noCache(state: RunState): boolean {
    if (state.noCache) return true
    for (let at = state.parent?.runId; at;) {
      const events = this.options.log.read(at)
      if (noCacheIn(events)) return true
      const started = events.find(e => e.kind === "run.started")
      at = started?.kind === "run.started" ? started.parent?.runId : undefined
    }

    return false
  }

  // The Run at the top of this one's line of parents, read from each one's run.started.
  private rootOf(runId: string): string {
    for (let at = runId; ;) {
      const started = this.options.log.read(at).find(e => e.kind === "run.started")
      const parent = started?.kind === "run.started" ? started.parent?.runId : undefined
      if (!parent) return at
      at = parent
    }
  }

  // Runs one Node to its result and takes its edges. What the result means for the whole run comes back as an Ending, for the loop to apply.
  // After a wait for a usage limit, paused says which attempt and session it goes on with.
  private async step(flow: Flow, state: RunState, node: FlowNode, signal: AbortSignal, paused?: { attempt: number; sessionId?: string }): Promise<Ending | undefined> {
    const { log } = this.options
    const runId = state.runId
    // An End needs no executor: it records how its branch went and takes no edge, so the branch closes.
    if (node.type === "end") {
      const template = templateOf(node, "reason")
      const reason = template === undefined ? undefined : renderTemplate(template, state.data())
      log.append({ kind: "node.started", runId, nodeId: node.id, ...this.inputOf(node, state) })
      log.append({ kind: "node.finished", runId, nodeId: node.id, output: { outcome: node.outcome, reason }, costUsd: 0 })

      return undefined
    }
    let result: NodeResult
    let cause = ""
    // Retries come before the run's error edge, so a transient fault never reaches the fallback while attempts are left.
    for (let attempt = paused?.attempt ?? 1, resume = node.type === "agent" ? paused?.sessionId : undefined; ; attempt++) {
      // From the second attempt on, the Run as it stands now, so the input records what earlier attempts added.
      const given = attempt === 1 ? state : this.state(flow, runId)
      log.append({ kind: "node.started", runId, nodeId: node.id, ...this.inputOf(node, given) })
      result = await this.execute(node, given, signal, resume, attempt)
      if (result.kind !== "failed") break
      // Killed by being let go: nothing is logged, so the node's last event is its start and the next engine runs it again.
      if (signal.reason instanceof LetGo) return undefined

      cause = result.cause ?? failureKindOf(node.type)
      // A usage limit is no fault of the attempt, so whatever the retry policy, the Node waits for the reset and has it again; slotted() waits, with no slot held.
      if (cause === USAGE_LIMIT && !signal.aborted) {
        const now = (this.options.now ?? Date.now)()
        const until = Math.max(result.resetsAt?.getTime() ?? now + UNKNOWN_RESET_MS, now + LEAST_WAIT_MS)
        log.append({ kind: "node.retrying", runId, nodeId: node.id, attempt, cause, delaySec: Math.round((until - now) / 1000), reason: result.reason, ...spendOf(result), until: new Date(until).toISOString(), provider: (node.type === "agent" && node.provider) || DEFAULT_PROVIDER, ...(result.oneModel && { oneModel: true as const }) })

        return undefined
      }
      // The limits in force, read again since the attempt started.
      const inForce = this.state(flow, runId).nodeInForce(node)
      const retry = "retry" in inForce ? inForce.retry : undefined
      if (!retry || !this.retries(flow, runId, retry, attempt, cause, result.costUsd, signal)) break
      // A retry is a new start, so it needs what a first attempt does, except on the fallback path; the failed attempt's cost isn't logged yet.
      const now = this.state(flow, runId)
      const short = now.failedOver ? undefined : Engine.tooLittleFor(node, now, result.costUsd ?? 0)
      if (short) {
        log.append({ kind: "node.failed", runId, nodeId: node.id, reason: result.reason, cause, ...spendOf(result), skills: result.skills })
        return Object.assign(() => this.failOver(flow, runId, "stopped", short, "run:budget"), { sparing: true as const })
      }

      const delaySec = Engine.delayOf(retry, attempt)
      log.append({ kind: "node.retrying", runId, nodeId: node.id, attempt, cause, delaySec, reason: result.reason, ...spendOf(result) })
      await (this.options.sleep ?? sleep)(delaySec * 1000, signal)
      // Let go mid-wait: the node stays at node.retrying, which the next engine also runs again.
      if (signal.reason instanceof LetGo) return undefined
      // Aborted mid-wait: the attempt stays the node's one failure, its cost already counted by node.retrying, and the run loop stops the run.
      if (signal.aborted) {
        log.append({ kind: "node.failed", runId, nodeId: node.id, reason: result.reason, cause, skills: result.skills })
        return undefined
      }

      // Only an agent can pick up where it stopped; the session is the failed attempt's, not the node's last finished one.
      resume = node.type === "agent" ? result.sessionId : undefined
    }

    if (result.kind === "failed") {
      log.append({ kind: "node.failed", runId, nodeId: node.id, reason: result.reason, cause, ...spendOf(result), skills: result.skills, ...reuseOf(result) })
      // Killed because the run was stopped: the run loop records it stopped, with whoever stopped it.
      if (signal.aborted) return undefined

      const reason = `${node.id}: ${result.reason}`

      return () => this.fail(flow, runId, reason, cause)
    }

    // The loop goes on with other branches, and returns "waiting" when only waiting nodes are left.
    if (result.kind === "waiting") {
      for (const { channel, reason } of result.askFailures ?? []) log.append({ kind: "channel.failed", runId, nodeId: node.id, channel, reason })
      log.append({ kind: "node.waiting", runId, nodeId: node.id, until: result.until.toISOString(), question: result.question, ...(result.options && { options: result.options }), ...(result.asks && { asks: result.asks }) })

      return undefined
    }

    const port = await portOfResult(node, result.output)
    log.append({ kind: "node.finished", runId, nodeId: node.id, output: result.output, ...spendOf(result), costUsd: result.costUsd ?? 0, skills: result.skills, port, ...reuseOf(result) })

    return this.follow(flow, runId, node, result.output, port)
  }

  // The attempt's input as node.started records it, or nothing for a Node with none.
  private inputOf(node: FlowNode, state: RunState) {
    // The Node as its executor is handed it, with the limits in force for this Run.
    const input = nodeInput(state.nodeInForce(node), state.data(), this.options.mask ?? maskSecrets, state.workspace?.type)

    return input && { input }
  }

  // A loop through a subflow Node starts a new child Run each visit, so without this its agents would lose their sessions.
  private carriedSession(state: RunState, nodeId: string): string | undefined {
    const visit = state.parent?.visit ?? 0
    const previous = this.siblings(state)
      .filter(c => (c.parent?.visit ?? 0) < visit)
      .sort((a, b) => (b.parent?.visit ?? 0) - (a.parent?.visit ?? 0) || b.seq - a.seq)[0]
    if (!previous) return undefined
    const finished = this.options.log.read(previous.runId).filter(e => e.kind === "node.finished" && e.nodeId === nodeId).at(-1)

    return finished?.kind === "node.finished" ? finished.sessionId : undefined
  }

  // The other child Runs the same subflow Node started for the same item, which may have shared a session with this one.
  private siblings(state: RunState) {
    const { parent } = state
    if (!parent) return []

    return this.options.log.children(parent.runId).filter(c => c.runId !== state.runId && c.parent?.nodeId === parent.nodeId && (c.parent.index ?? 0) === (parent.index ?? 0))
  }

  // Read from whole logs, since an attempt a retry set aside still added to its session.
  private sessionTotal(state: RunState, nodeId: string, sessionId: string): number | undefined {
    const events = [state.runId, ...this.siblings(state).map(c => c.runId)]
      .flatMap(runId => this.options.log.read(runId))
      .filter(e => "nodeId" in e && e.nodeId === nodeId)
      .sort((a, b) => a.seq - b.seq)

    return sessionTotalOf(events, sessionId)
  }

  private async execute(node: FlowNode, state: RunState, signal: AbortSignal, resumeSession?: string, attempt = 1): Promise<NodeResult> {
    const executor = this.options.executors[node.type] as { run: (...args: unknown[]) => Promise<NodeResult> } | undefined
    if (!executor) return { kind: "failed", reason: `no executor for ${node.type} nodes yet`, cause: failureKindOf(node.type) }

    // The executor reads limits off the Node and the policy, so it is handed both with the limits in force.
    const handed = state.nodeInForce(node)
    try {
      const visit = this.options.log.read(state.runId).filter(e => (e.kind === "node.finished" || e.kind === "node.failed") && e.nodeId === node.id).length
      const ctx = { runId: state.runId, visit, data: state.data(), edges: edgesOut(state.flow, node.id), workspace: state.workspace!.path, shared: state.workspace!.type === "shared", policy: state.policyInForce, remainingUsd: Engine.offerOf(state), session: state.sessionOf(node.id) ?? this.carriedSession(state, node.id), sessionTotalUsd: (sessionId: string) => this.sessionTotal(state, node.id, sessionId), log: (entry: NodeLogEntry) => void this.options.log.append({ kind: "node.log", runId: state.runId, nodeId: node.id, entry }), ...(resumeSession && { resumeSession }) }

      const scope = this.options.nodeScope?.(state.runId, node.id)
      // Any Node in a worktree the Run owns, as a script may commit too; a shared folder is a person's, and their commits are theirs.
      const ws = state.workspace!
      const commits = ws.type === "worktree" ? ProtectedCommits.take(ws.path, state.policyInForce.protect, { base: ws.baseCommit, baseRef: ws.baseRef, branch: ws.branch, kind: failureKindOf(node.type) }) : undefined
      // A protected commit already on the branch is one the Node can't clear, so it fails before anything is spent on it.
      const already = commits?.check({ kind: "finished", output: undefined })
      if (already?.kind === "failed") return already
      // A retry policy's attempts are there to run the command again, so only a first attempt looks for a result to reuse.
      const reuse = await this.reuse(handed, state, ctx, attempt === 1)
      if (reuse?.hit) return commits ? commits.check(reuse.hit) : reuse.hit
      const result = await (scope ? scope(() => executor.run(handed, ctx, signal)) : executor.run(handed, ctx, signal))
      const checked = commits ? commits.check(result) : result

      return reuse && checked === result && result.kind !== "waiting" && reusable(result) ? { ...result, cacheKey: reuse.key } : checked
    } catch (err) {
      return { kind: "failed", reason: (err as Error).message, cause: failureKindOf(node.type) }
    }
  }

  // For a `cache: "tree"` Node, its key, and the earlier attempt with that key as this attempt's result when there is one and lookup is on.
  // A worktree git can't read gives no key, and the command simply runs.
  private async reuse(node: FlowNode, state: RunState, ctx: RunContext, lookup: boolean): Promise<{ key: string; hit?: NodeResult } | undefined> {
    if ((node.type !== "gate" && node.type !== "script") || node.cache !== "tree") return undefined
    let key: string
    try {
      key = await treeKey(ctx.workspace, commandArgv(commandOf(node), ctx), (await fl0Env(ctx)).stable)
    } catch {
      return undefined
    }
    // A forced run and the Node a retry starts from still record their key, so a later visit can reuse what they found.
    if (!lookup || this.noCache(state) || retriedFrom(state, node.id)) return { key }

    const { log } = this.options
    const query: CacheQuery = { runId: state.runId, flowId: state.flow.id, flowVersion: state.flow.version, ...(state.flowHash && { flowHash: state.flowHash }), nodeId: node.id, cacheKey: key }
    const hit = log.cacheHit ? log.cacheHit(query) : log.read(state.runId).findLast(e => isCacheHit(e, query))
    if (!hit) return { key }
    const reused = { cacheKey: key, cached: { runId: hit.runId, seq: hit.seq }, costUsd: 0 }

    return { key, hit: hit.kind === "node.finished" ? { kind: "finished", output: hit.output, ...reused } : { kind: "failed", reason: hit.reason, ...(hit.cause && { cause: hit.cause }), ...reused } }
  }

  // Takes the edges on the port the node's result chose whose `when` holds and whose limit isn't reached.
  // A port with no edges, or a node with no port, ends the branch; one whose edges all miss leaves the run stuck.
  private async follow(flow: Flow, runId: string, node: FlowNode, output: unknown, port: string | undefined): Promise<Ending | undefined> {
    if (port === undefined) return undefined
    const outgoing = edgesOn(flow, node.id, port)
    // Before the Edges it takes, so what follows the spent Edge is the way the Decision went on.
    this.logSpent(runId, node, output)
    const { taken, exhausted } = await this.take(flow, runId, outgoing, output)

    if (taken > 0 || outgoing.length === 0) return undefined
    if (exhausted.length) return () => this.failOver(flow, runId, "stuck", exhausted.join("; "), "run:max_traversals")

    return async () => this.finish(runId, "stuck", `no edge out of ${node.id} matched`)
  }

  // Node failure edges are gone (ADR 0009 supersedes ADR 0002's): a failed node has retried already, so it takes the run's error port, with its cause as the kind.
  private fail(flow: Flow, runId: string, reason: string, cause: string): Promise<RunOutcome | undefined> {
    return this.failOver(flow, runId, "failed", reason, cause)
  }

  // A stopped run, or one with a node failure nothing caught, takes its failure edge from "run", once, if the edge's condition holds; otherwise it finishes as it would have.
  private async failOver(flow: Flow, runId: string, status: RunStatus, reason: string, kind: string): Promise<RunOutcome | undefined> {
    const state = this.state(flow, runId)
    const edge = flow.edges.find(e => e.from.node === RUN_SOURCE && isFailure(e))
    if (!edge || state.failedOver) return this.finish(runId, status, reason)

    const data = { ...state.data(), output: { reason, kind } }
    if (edge.when && !(await jsonata(edge.when).evaluate(data))) return this.finish(runId, status, reason)

    this.options.log.append({ kind: "run.failed-over", runId, status, reason, cause: kind })
    this.options.log.append({ kind: "edge.taken", runId, edgeId: edge.id, traversal: 1 })

    return undefined
  }

  // A switch that passed over a case whose loop Edge had run out says so in its output; the Edge is recorded as spent, so a retry goes on from the Decision.
  private logSpent(runId: string, node: FlowNode, output: unknown): void {
    if (node.type !== "decision" || node.mode !== "switch") return
    const spent = (output as { spent?: unknown } | null)?.spent
    if (typeof spent === "string") this.options.log.append({ kind: "edge.spent", runId, edgeId: spent })
  }

  private async take(flow: Flow, runId: string, edges: FlowEdge[], output: unknown): Promise<{ taken: number; exhausted: string[] }> {
    const state = this.state(flow, runId)
    const data = { ...state.data(), output }
    const exhausted: string[] = []
    const taken: { edgeId: string; traversal: number }[] = []

    for (const edge of edges) {
      if (edge.when && !(await jsonata(edge.when).evaluate(data))) continue

      const traversal = state.traversals(edge.id) + 1
      if (edge.maxTraversals !== undefined && traversal > edge.maxTraversals) {
        exhausted.push(limitReason(edge))
        continue
      }

      taken.push({ edgeId: edge.id, traversal })
    }
    // Logged together once all are decided, with no await between, so a run isn't left with only some of a node's edges taken.
    for (const edge of taken) this.options.log.append({ kind: "edge.taken", runId, ...edge })

    return { taken: taken.length, exhausted }
  }

  // A run resumed after waiting keeps the workspace it opened first.
  private async open(flow: Flow, runId: string): Promise<Workspace> {
    const state = this.state(flow, runId)
    if (flow.workspace.type === "inherit" || state.workspaceInherited) return this.inherit(flow, runId)
    if (state.workspace) return state.workspace

    const workspace = await this.options.workspaces.open({ runId, flow, trigger: state.trigger })
    const stack = stackOf(state.trigger, workspace)
    this.options.log.append({ kind: "workspace.opened", runId, workspace, ...(stack && { stack }) })

    return workspace
  }

  // A child Run takes its parent's workspace as it is now, path and branch, and logs it as inherited so it never closes it.
  private inherit(flow: Flow, runId: string): Workspace {
    const state = this.state(flow, runId)
    const parent = state.parent?.runId
    if (!parent) throw new Error(`flow ${flow.id} works in its parent's workspace ("inherit"), but this Run has no parent: start it from a subflow node`)
    const workspace = workspaceOf(this.options.log.read(parent))
    if (!workspace) throw new Error(`flow ${flow.id} works in its parent's workspace ("inherit"), but its parent's workspace is closed`)
    if (state.workspace && JSON.stringify(state.workspace) === JSON.stringify(workspace)) return workspace

    this.options.log.append({ kind: "workspace.opened", runId, workspace, inherited: true })

    return workspace
  }

  // A workspace that can't be removed without losing work is kept and reported on the run.
  private async close(runId: string, workspace: Workspace) {
    const { log, workspaces } = this.options
    const closed = await workspaces.close(workspace).catch((err: Error) => ({ removed: false as const, reason: err.message }))

    if (closed.removed) log.append({ kind: "workspace.removed", runId, path: workspace.path })
    else if (closed.reason) log.append({ kind: "workspace.kept", runId, path: workspace.path, reason: closed.reason })
  }

  // Whether a failed attempt runs again: its cause is covered, attempts are left, and the run can still afford it.
  private retries(flow: Flow, runId: string, retry: RetryPolicy, attempt: number, cause: string, costUsd: number | undefined, signal: AbortSignal): boolean {
    if (!retry.on.includes(cause) || attempt >= retry.maxAttempts || signal.aborted) return false

    // The failed attempt's cost isn't logged yet, so count it here.
    const state = this.state(flow, runId)

    return state.spentUsd + (costUsd ?? 0) < state.budgetUsd
  }

  // Why a node that spends money can't start, or undefined if it can. What is left is weighed against minNodeUsd, so a
  // small run's reserve doesn't keep its agents from ever starting; and a node the reserve would leave $0 never starts.
  // Not private: retryableOf weighs a retry's first Node by the same rule.
  static tooLittleFor(node: FlowNode, state: RunState, unloggedUsd = 0): string | undefined {
    if (!(node.type === "agent" || (node.type === "decision" && node.mode === "judge"))) return undefined

    const { budgetUsd, minNodeUsd = 1, reserveUsd = budgetUsd * 0.1 } = state.policyInForce
    const leftUsd = budgetUsd - state.spentUsd - unloggedUsd
    const neededUsd = Math.min(state.nodeBudgetUsd(node) ?? minNodeUsd, minNodeUsd)
    const left = `${node.id} not started: $${leftUsd.toFixed(2)} left of the $${budgetUsd} run budget`

    if (leftUsd < neededUsd) return `${left}, below $${neededUsd}`
    if (Engine.offerOf(state, unloggedUsd) <= 0) return `${left}, all of it in the $${reserveUsd.toFixed(2)} reserve`

    return undefined
  }

  // The SDK checks maxBudgetUsd only after each turn, so a session ends past its cap by up to one turn and reports the
  // full cost in total_cost_usd. Checked with packages/engine/src/probe-budget-cap.ts against claude-agent-sdk 0.3.337:
  // a $0.02 cap stopped after turn 1 at $0.139 (error_max_budget_usd); a $0.13 cap stopped after turn 3 at $0.134.
  // A session whose overshooting turn is also its last reports "success", as FL0-71's build did: $3.66 against a $0.66 cap.
  // So a node is offered what is left less a reserve, and an overshooting turn spends the reserve, not money past the budget.
  // The fallback path gets the reserve back: it runs once the budget is spent, and the reserve is there for it to use.
  private static offerOf(state: RunState, unloggedUsd = 0): number {
    const { budgetUsd, reserveUsd = budgetUsd * 0.1 } = state.policyInForce
    const leftUsd = budgetUsd - state.spentUsd - unloggedUsd

    return Math.max(0, state.failedOver ? leftUsd : leftUsd - reserveUsd)
  }

  private static delayOf(retry: RetryPolicy, attempt: number): number {
    return Math.min(retry.intervalSec * retry.backoffRate ** (attempt - 1), retry.maxDelaySec)
  }

  private state(flow: Flow, runId: string): RunState {
    return new RunState(flow, runId, this.options.log.read(runId))
  }

  private finish(runId: string, status: RunStatus, reason?: string): RunOutcome {
    const flow = this.flowOf(runId)
    // Rounded to cents, so float sums don't report a stray fraction.
    const state = this.state(flow, runId)
    const overspentUsd = Math.round((state.spentUsd - state.budgetUsd) * 100) / 100
    this.options.log.append({ kind: "run.finished", runId, status, reason, ...(overspentUsd > 0 && { overspentUsd }) })

    return { status, reason }
  }
}

// The port a finished node's result picks: a judge's or switch's choice, an expr decision's yes when its output is $boolean-true, a gate's pass on exit code 0, else its type's first port.
export async function portOfResult(node: PortSource, output: unknown): Promise<string | undefined> {
  // A judge's and a switch's output is an object, always truthy, so its port is the choice in it.
  if (node.type === "decision" && (node.mode === "judge" || node.mode === "switch")) return (output as { choice?: string } | null)?.choice
  if (node.type === "decision") return (await truthy(output)) ? "yes" : "no"
  if (node.type === "gate") return (output as { exitCode?: unknown } | null)?.exitCode === 0 ? "pass" : "fail"

  return PORTS[node.type][0]?.id
}

// A node's edges on a port; an old node failure edge, which only a version that no longer validates still has, is on none.
const edgesOn = (flow: Flow, nodeId: string, port: string): FlowEdge[] =>
  flow.edges.filter(e => e.from.node === nodeId && e.on !== "failure" && e.from.port === port)

// A node's edges on any port, for an executor that chooses between them.
const edgesOut = (flow: Flow, nodeId: string): FlowEdge[] =>
  flow.edges.filter(e => e.from.node === nodeId && e.on !== "failure")

// A version stored in an older format can reach the engine unparsed, so it is migrated here as parsing would; a newer one can't be run.
const current = (flow: Flow): Flow => {
  const migrated = migrateFlow(flow)
  if (!migrated.ok) throw new Error(migrated.message)

  return migrated.flow as Flow
}

// Whether a Run, as its state stands, can be retried, or with the limits given; refusals use the words fl0 retry prints.
export function retryableOf(state: RunState, { from, limits }: Omit<RetryRequest, "by"> = {}): Retryable {
  const id = short(state.runId)
  const ended = endOf(state.events)
  if (!state.finished || !ended) return { ok: false, reason: `run ${id} is still ${state.waiting().length ? "waiting" : "running"}; there is nothing to retry yet` }
  if (ended.status === "succeeded") return { ok: false, reason: `run ${id} succeeded; there is nothing to retry` }

  const node = from ?? state.stoppedAt()
  if (!node) return { ok: false, reason: `run ${id} stopped before any Node started; give --from` }
  // The Node that was next when the budget ran out never started, and is where the Run goes on; one named has to have run.
  if (from !== undefined && !state.startedNodes().has(node)) return { ok: false, reason: `${node} never started in this Run, so it can't be retried from` }
  const kept = state.keptCount(node)
  const limitEdge = state.limitEdge()?.id
  const spentEdge = limitEdge ? undefined : state.spentEdge()?.id
  const where = { from: node, kept, ...(limitEdge && { limitEdge }), ...(spentEdge && { spentEdge }) }
  // Weighed as the engine will weigh it once retried: with the new limits in force, and `from` about to start.
  const seq = (state.events.at(-1)?.seq ?? 0) + 1
  const after = new RunState(state.flow, state.runId, [
    ...state.events,
    ...(limits ? [{ kind: "run.limits" as const, runId: state.runId, ...limits, by: "", seq, at: "" }] : []),
    { kind: "run.retried" as const, runId: state.runId, from: node, by: "", seq: seq + 1, at: "" },
  ])
  const budgetUsd = after.budgetUsd
  const fromNode = state.flow.nodes.find(n => n.id === node)
  if (state.spentUsd >= budgetUsd || (fromNode && Engine.tooLittleFor(fromNode, after))) return { ok: false, reason: `run ${id} stopped on its budget (${usd(state.spentUsd)} of ${usd(budgetUsd)} spent); add --budget to give it more`, ...where, needs: "budget" }

  return { ok: true, ...where }
}

const short = (runId: string) => runId.slice(0, 8)

// Whether a Run's reason is one the engine gives a budget stop: "run budget of $5 spent", or an agent "not started: … of the $5 run budget, below …".
export const budgetStopped = (reason: string | undefined): boolean => /\brun budget\b/.test(reason ?? "")

// Whether the Node is the one the Run's latest retry starts from and hasn't had its result since: a retry is asked for to run it again.
function retriedFrom(state: RunState, nodeId: string): boolean {
  const retried = state.events.findLast(e => e.kind === "run.retried")
  if (retried?.kind !== "run.retried" || retried.from !== nodeId) return false

  return !state.events.some(e => e.seq > retried.seq && (e.kind === "node.finished" || e.kind === "node.failed") && e.nodeId === nodeId)
}

// Only a command that ran to its own exit may be reused: a gate's either way, a script's failure only when it exited.
const reusable = (result: NodeResult): boolean => result.kind !== "waiting" && result.reusable !== false && (result.kind === "finished" || result.cause === "script")

// What a result event records of a reused attempt, or of the key a later one may reuse it by.
const reuseOf = (result: Exclude<NodeResult, { kind: "waiting" }>) => ({ ...(result.cacheKey && { cacheKey: result.cacheKey }), ...(result.cached && { cached: result.cached }) })
const usd = (n: number) => `$${Math.round(n * 100) / 100}`

// What an attempt's result records of its cost: the attempt's own, and which session it left at what total.
const spendOf = ({ costUsd, sessionId, sessionUsd, tokens }: Exclude<NodeResult, { kind: "waiting" }>) =>
  ({ costUsd, sessionId, ...(sessionUsd !== undefined && { sessionUsd }), ...(tokens && { tokens }) })

// The blocker a stacked ticket's Run is built on, from its trigger's `stacksOn`, with the head its worktree started from.
function stackOf(trigger: unknown, workspace: Workspace): Stack | undefined {
  const on = (trigger as { stacksOn?: { key?: unknown; pr?: unknown; branch?: unknown } } | undefined)?.stacksOn
  if (workspace.type !== "worktree" || !workspace.baseCommit || typeof on?.key !== "string" || typeof on.pr !== "number" || typeof on.branch !== "string") return undefined

  return { on: on.key, pr: on.pr, branch: on.branch, sha: workspace.baseCommit }
}
