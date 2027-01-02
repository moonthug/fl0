import { randomUUID } from "node:crypto"
import { RunAnswers, RunChanges, RunLeases, RunStops, flowHash, type Db, type FlowVersions, type RunSummary, type SqliteEventLog } from "@fl0/db"
import { LetGo, NotWaitingError, RunState, endOf, type AnswerSource, type Engine, type Retried, type RetryRequest, type RunOutcome, type SubflowExecutorOptions } from "@fl0/engine"
import type { Flow, HumanAnswer } from "@fl0/graph"
import { answerProblem } from "./answers.ts"
import type { FlowFolder } from "./flows.ts"
import { limitProblem } from "./limits.ts"

// Finds the Flow a run started on: the graph its hash names, its own pinned graph, the first graph seen for its version, or the file when that is still the same version.
export type FlowLoader = (flowId: string, version: number, runId: string, hash?: string) => Promise<Flow | undefined>

export function flowLoader(versions: FlowVersions, flows: FlowFolder): FlowLoader {
  return async (flowId, version, runId, hash) => {
    const recorded = (hash && versions.get(flowId, version, hash)?.flow) || versions.forRun(runId) || versions.get(flowId, version)?.flow
    if (recorded) return recorded
    const entry = await flows.get(flowId)

    return entry?.ok && entry.flow.version === version ? entry.flow : undefined
  }
}

// A subflow node's child Flow, read when the node runs and recorded as startRun does; a child Run left by an earlier process goes on with the graph it started on.
export function childFlows(versions: FlowVersions, folder: FlowFolder): Required<Pick<SubflowExecutorOptions, "flows" | "hashOf">> {
  return {
    flows: async (id, left) => {
      if (left) return flowLoader(versions, folder)(id, left.version, left.runId, left.hash)
      const entry = await folder.get(id)

      return entry?.ok ? versions.see(entry.flow, { source: "run" }).flow : undefined
    },
    // Hashes the graph see() returned, so it is that row's hash.
    hashOf: flowHash,
  }
}

// leases and answers make it share fl0.db with other processes (ADR 0006); without them it looks after every waiting run it finds.
export type HumanWaitsDeps = {
  engine: Engine
  log: SqliteEventLog
  load: FlowLoader
  now?: () => number
  leases?: RunLeases
  answers?: RunAnswers
  // Stop requests from fl0 stop, taken for the runs this process holds.
  stops?: RunStops
  // Changes to a Run's limits from fl0 limit, taken for the runs this process holds.
  changes?: RunChanges
  // How often start() renews leases, takes posted answers and looks for runs to take over.
  pollMs?: number
  // Called when this process takes on a run it didn't start, so fl0 watch can print it.
  follow?: (runId: string) => void
  // False for fl0 run: it looks after only the runs it tracks, and leaves others' waiting and dead runs to fl0 serve and fl0 watch.
  adopt?: boolean
  // True for fl0 serve and fl0 watch: a running run whose process is gone is run on from its event log, by whichever finds it first.
  resumeLost?: boolean
  // True for fl0 serve: when it closes, its runs are let go, still running in fl0.db for the next process, not stopped.
  letGo?: boolean
}

// Where an answer went: applied here, posted for the process that holds the run, or nowhere.
export type Offered =
  | { ok: true; queued: false }
  | { ok: true; queued: true; owner: string }
  | { ok: false; reason: "not waiting" | "no owner" }
  | { ok: false; reason: "bad answer"; problem: string }

// setTimeout overflows past about 24.8 days, so a longer wait re-arms on the way.
const MAX_DELAY = 2 ** 31 - 1

// Runs waiting on people, for both fl0 serve and fl0 watch: a timer per waiting node calls engine.timeout,
// answers resume them, and resume() finds them again after a restart, along with the running runs a process left behind. With leases, only the run's owner acts on it.
export class HumanWaits {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  // A listener on each waiting node's channels, stopped once the node is answered, times out or the run is let go.
  private readonly listening = new Map<string, () => void>()
  // Runs this process holds the lease on.
  private readonly held = new Set<string>()
  private readonly now: () => number
  private ticker?: ReturnType<typeof setInterval>
  // One per run, so a run can be stopped on its own; close() stops them all and waits for them.
  private readonly controllers = new Map<string, AbortController>()
  private readonly going = new Set<Promise<void>>()
  // How many engine calls are driving each run here: such a run keeps its lease and controller until they end.
  private readonly driving = new Map<string, number>()
  private closed = false
  // Set once the process is going, so a tick doesn't take up again a Run it has just let go.
  private leaving = false
  // Runs whose Flow version couldn't be found, so each is reported once rather than on every poll.
  private readonly missing = new Set<string>()

  constructor(private readonly deps: HumanWaitsDeps) {
    this.now = deps.now ?? Date.now
  }

  // Ticks every pollMs until close().
  start() {
    this.ticker ??= setInterval(() => void this.tick().catch(err => console.error("looking after waiting runs failed:", err)), this.deps.pollMs ?? 2_000)
  }

  // Renews the leases held, applies answers posted for those runs, and takes over runs whose owner is gone.
  // The run list is read once per tick: it scans the whole event log.
  async tick(): Promise<void> {
    const runs = this.deps.log.runs()
    const status = new Map(runs.map(r => [r.id, r.status]))
    for (const runId of [...this.held]) {
      // Another process may have finished it since: its lease isn't to be taken again.
      const s = status.get(runId)
      if (s !== "waiting" && s !== "running") {
        this.drop(runId)
        continue
      }
      if (!this.hold(runId)) continue
      const stop = this.deps.stops?.take(runId)
      if (stop) {
        void this.stop(runId, `stopped by ${stop.by}`)
        continue
      }
      const changes = this.deps.changes?.take(runId) ?? []
      if (changes.length) await this.applyLimits(runs.find(r => r.id === runId)!, changes)
      for (const { nodeId, answer, wait } of this.deps.answers?.take(runId) ?? []) void this.answer(runId, nodeId, answer, { channel: "ui", by: "canvas", ...(wait !== undefined && { wait }) })
    }
    await this.resume(runs)
  }

  // Follows a run the engine is driving: arms timers when it waits, and finishes it in the log if the engine throws.
  track(runId: string, outcome: Promise<RunOutcome | undefined>): Promise<void> {
    if (this.closed) return outcome.then(() => {}, () => {})
    this.hold(runId)
    this.driving.set(runId, (this.driving.get(runId) ?? 0) + 1)
    const ended = () => {
      const n = (this.driving.get(runId) ?? 1) - 1
      if (n > 0) this.driving.set(runId, n)
      else this.driving.delete(runId)
    }

    const tracked: Promise<void> = outcome.then(
      () => {
        ended()
        this.arm(runId)
      },
      err => {
        ended()
        this.settle(runId)
        // Someone else answered first, so this answer is simply too late.
        if (err instanceof NotWaitingError) return
        console.error(`run ${runId} failed:`, err)
        // Finish it in the log, so it isn't listed as running and its sockets close.
        if (!endOf(this.deps.log.read(runId))) {
          this.deps.log.append({ kind: "run.finished", runId, status: "failed", reason: (err as Error).message })
        }
      },
    ).finally(() => this.going.delete(tracked))
    this.going.add(tracked)

    return tracked
  }

  // Whether nodeId waits in runId, giving the engine the run's Flow first if this process didn't start it.
  // A run another process is still driving isn't this server's to answer: both would run its nodes.
  async isWaiting(runId: string, nodeId: string): Promise<boolean> {
    return (await this.waitingOn(runId, nodeId)) !== undefined
  }

  // The node's wait, with its options, as isWaiting finds it.
  private async waitingOn(runId: string, nodeId: string) {
    const run = this.deps.log.run(runId)
    if (run?.status !== "waiting" && !this.deps.engine.knows(runId)) return undefined
    if (!run || !(await this.adopt(run))) return undefined

    return this.deps.engine.waiting(runId).find(w => w.nodeId === nodeId)
  }

  // An answer from the canvas: applied here if this process holds or can take the run, else posted to its owner.
  // A posted answer comes from the canvas; who gave it isn't kept in the mailbox.
  async offer(runId: string, nodeId: string, answer: HumanAnswer, from?: AnswerSource): Promise<Offered> {
    const waiting = await this.waitingOn(runId, nodeId)
    if (!waiting) return { ok: false, reason: "not waiting" }
    // An answer for a wait the Node has since moved past, as from a stale page or a retried POST, is too late for the wait it now has.
    const wait = this.deps.engine.waitOf(runId, nodeId)
    if (from?.wait !== undefined && from.wait !== wait) return { ok: false, reason: "not waiting" }
    const problem = answerProblem(waiting.options, answer)
    if (problem) return { ok: false, reason: "bad answer", problem }
    if (this.hold(runId)) {
      void this.answer(runId, nodeId, answer, { ...from, wait })

      return { ok: true, queued: false }
    }
    const owner = this.deps.leases?.holder(runId)
    if (!owner || !this.deps.answers) return { ok: false, reason: "no owner" }
    // The row names its wait, so the owner, taking it later, refuses it if the Node has waited again since.
    this.deps.answers.post(runId, nodeId, answer, wait)

    return { ok: true, queued: true, owner }
  }

  answer(runId: string, nodeId: string, answer: HumanAnswer, from: AnswerSource = { channel: "ui", by: "canvas" }): Promise<void> {
    this.clear(runId, nodeId)

    return this.track(runId, this.deps.engine.answer(runId, nodeId, answer, this.signal(runId), from))
  }

  // Retries a finished Run here: nobody holds a finished Run, so this process takes its lease and drives it to its end (ADR 0015).
  // `done` settles once the Run ends again or waits.
  async retry(run: RunSummary, request: RetryRequest): Promise<Exclude<Retried, { kind: "retrying" }> | (Omit<Extract<Retried, { kind: "retrying" }>, "done"> & { done: Promise<void> })> {
    if (!(await this.adopt(run))) return { kind: "refused", reason: `run ${run.id.slice(0, 8)}: ${run.flowId} v${run.flowVersion}, the Flow version it started on, can't be found` }
    if (!this.hold(run.id)) return { kind: "refused", reason: `run ${run.id.slice(0, 8)} is held by ${this.deps.leases?.holder(run.id) ?? "another process"}; it is still going` }
    // The call counts as driving the Run, so a retry refused beside one that went ahead leaves the lease to it.
    const busy = (n: number) => {
      const count = (this.driving.get(run.id) ?? 0) + n
      if (count > 0) this.driving.set(run.id, count)
      else this.driving.delete(run.id)
    }
    const letGo = () => {
      busy(-1)
      if (!this.driving.has(run.id)) this.settle(run.id)
    }
    busy(1)
    let retried: Retried
    try {
      retried = await this.deps.engine.retry(run.id, request, this.signal(run.id))
    } catch (err) {
      letGo()
      throw err
    }
    if (retried.kind === "refused") {
      letGo()

      return retried
    }
    busy(-1)

    return { ...retried, done: this.track(run.id, retried.done) }
  }

  // The run's own stop signal, for every engine call that drives it in this process.
  signal(runId: string): AbortSignal {
    let controller = this.controllers.get(runId)
    if (!controller) this.controllers.set(runId, (controller = new AbortController()))

    return controller.signal
  }

  // Drives a child Run a subflow Node started here, as the parent is: it takes the child's lease, so fl0 stop on the child reaches this process, and its stop signal.
  // A child whose lease another live process holds is that process's to drive: running it here too would do its work twice, so it is refused.
  drive(runId: string): { signal: AbortSignal; done: () => void } {
    if (!this.hold(runId)) throw new Error(`child run ${runId} is held by ${this.deps.leases?.holder(runId) ?? "another process"}`)
    this.driving.set(runId, (this.driving.get(runId) ?? 0) + 1)

    return {
      signal: this.signal(runId),
      done: () => {
        const n = (this.driving.get(runId) ?? 1) - 1
        if (n > 0) return void this.driving.set(runId, n)
        this.driving.delete(runId)
        this.settle(runId)
      },
    }
  }

  // Stops one run: a loop driving it here ends at once, a run that only waits is finished stopped, and its lease goes back.
  async stop(runId: string, reason: string): Promise<void> {
    this.clearRun(runId)
    this.signal(runId)
    this.controllers.get(runId)!.abort(reason)
    const run = this.deps.log.run(runId)
    if (run && (this.deps.engine.knows(runId) || (await this.adopt(run)))) return this.track(runId, this.deps.engine.stop(runId, reason))
    if (run && !endOf(this.deps.log.read(runId))) this.deps.log.append({ kind: "run.finished", runId, status: "stopped", reason })
    this.settle(runId)
  }

  // Appends a run.limits event for each change taken, checked against the Run as it is now: it may have spent more since it was asked.
  // The engine reads them at its next check; a Node already running keeps the budget it was offered.
  private async applyLimits(run: RunSummary, changes: ReturnType<RunChanges["take"]>): Promise<void> {
    const flow = await this.deps.load(run.flowId, run.flowVersion, run.id, run.flowHash)
    for (const { by, ...change } of changes) {
      const problem = flow ? limitProblem(new RunState(flow, run.id, this.deps.log.read(run.id)), change) : `${run.flowId} v${run.flowVersion} can't be found`
      if (problem) console.error(`run ${run.id}: limits from ${by} not applied: ${problem}`)
      else this.deps.log.append({ kind: "run.limits", runId: run.id, ...change, by })
    }
  }

  // Lets go the Runs that only wait for a time, as for a usage limit's reset, so the next process takes the wait up where it is (ADR 0036).
  // A child Run goes with its parent, whose signal it follows.
  letGoPaused(reason: string): void {
    this.leaving = true
    for (const [runId, controller] of this.controllers) if (this.deps.engine.paused(runId) && !this.deps.log.run(runId)?.parent) controller.abort(new LetGo(reason))
  }

  // Re-arms every run left waiting that no other live process holds; a deadline already past times out at once.
  // A running run is armed only if this engine drives it: another process may still be working on it, and both would run its nodes.
  // A running run no engine here knows, whose lease has lapsed, lost its process: with resumeLost it is run on from its event log,
  // on the Flow version it started on, and the node it was in runs again; otherwise, or if that version is gone, it is recorded stopped.
  // A run left waiting for a time is run on the same way, by whichever process gets its lease, and waits out what is left.
  async resume(runs = this.deps.log.runs()): Promise<void> {
    for (const run of runs) {
      if (this.deps.adopt === false && !this.driving.has(run.id) && !this.held.has(run.id)) continue
      const paused = run.pausedUntil !== undefined && !this.driving.has(run.id)
      if (paused && (this.leaving || !this.deps.resumeLost)) continue
      if (paused || (run.status === "running" && !this.deps.engine.knows(run.id))) {
        // A child Run is its parent's to go on with: run on here too, its work would be done twice. Once the parent has finished, nothing will, so it is recorded stopped.
        const parent = run.parent && runs.find(r => r.id === run.parent!.runId)
        if (parent?.status === "running" || parent?.status === "waiting") continue
        // A paused run was let go or its lease lapsed, so taking the lease is enough; it is read again, as it may have gone on since the list was.
        const free = paused ? this.hold(run.id) : this.deps.leases && !this.held.has(run.id) && this.lost(run, this.deps.leases) && this.hold(run.id)
        if (free) {
          if (paused && !this.deps.log.run(run.id)?.pausedUntil) {
            this.settle(run.id)
            continue
          }
          if (this.deps.resumeLost && !run.parent && (await this.adopt(run))) {
            void this.track(run.id, this.deps.engine.run(run.id, this.signal(run.id)))
            continue
          }
          this.deps.log.append({ kind: "run.finished", runId: run.id, status: "stopped", reason: "its fl0 process ended without stopping it" })
          this.settle(run.id)
        }
        continue
      }
      // Still being driven here: it keeps its lease, and arm() would let it go.
      if (this.driving.has(run.id)) {
        if (!this.held.has(run.id)) this.hold(run.id)
        continue
      }
      const mine = run.status === "running" && this.deps.engine.knows(run.id)
      if (run.status !== "waiting" && !mine) continue
      if (!this.held.has(run.id) && !this.hold(run.id)) continue
      if (await this.adopt(run)) this.arm(run.id)
      else this.settle(run.id)
    }
  }

  // Stops looking after runs and frees their leases at once; they stay waiting in fl0.db for the next process.
  // Stops the runs it resumed and waits for them to end, so none is left running with nobody driving it;
  // with letGo they are let go instead, left running in fl0.db for the next fl0 serve or a live fl0 watch to go on with.
  async close(reason = "aborted"): Promise<void> {
    this.closed = true
    clearInterval(this.ticker)
    this.ticker = undefined
    this.timers.forEach(clearTimeout)
    this.timers.clear()
    this.listening.forEach(stop => stop())
    this.listening.clear()
    for (const controller of this.controllers.values()) controller.abort(this.deps.letGo ? new LetGo(reason) : reason)
    await Promise.allSettled([...this.going])
    for (const runId of this.held) this.deps.leases?.release(runId)
    this.held.clear()
    this.controllers.clear()
  }

  // Takes or renews the run's lease; on losing it, drops the run's timers so only its new owner acts.
  private hold(runId: string): boolean {
    if (!this.deps.leases || this.deps.leases.acquire(runId)) {
      this.held.add(runId)

      return true
    }
    this.held.delete(runId)
    this.clearRun(runId)

    return false
  }

  // The run is over: its timers stop and its lease goes back, if it is still ours.
  private drop(runId: string) {
    this.clearRun(runId)
    this.settle(runId)
  }

  // A run with no lease yet may only just have been started by another process, so it counts as lost once older than a lease.
  private lost(run: RunSummary, leases: RunLeases): boolean {
    return leases.lapsed(run.id) || (!leases.holder(run.id) && this.now() - Date.parse(run.startedAt) > leases.ttlMs)
  }

  // The run no longer waits here: its lease goes back.
  private settle(runId: string) {
    if (!this.closed) this.controllers.delete(runId)
    if (!this.held.delete(runId)) return
    this.deps.leases?.release(runId)
  }

  private async adopt(run: RunSummary): Promise<boolean> {
    const runId = run.id
    if (this.deps.engine.knows(runId)) return true

    const flow = await this.deps.load(run.flowId, run.flowVersion, runId, run.flowHash)
    if (!flow) {
      if (!this.missing.has(runId)) console.error(`run ${runId} can't go on: ${run.flowId} v${run.flowVersion} can't be found`)
      this.missing.add(runId)

      return false
    }
    try {
      this.deps.engine.adopt(flow, runId)
    } catch (err) {
      // A Flow from a newer format can't be run by this fl0; the run stays as it is for one that can.
      if (!this.missing.has(runId)) console.error(`run ${runId} can't go on: ${(err as Error).message}`)
      this.missing.add(runId)

      return false
    }
    this.missing.delete(runId)
    this.deps.follow?.(runId)

    return true
  }

  // Arms a timer per waiting node, or gives the lease back when nothing waits.
  // It also listens on each waiting node's channels until clear() stops it.
  private arm(runId: string) {
    if (this.closed) return
    const waiting = this.deps.engine.waiting(runId)
    if (!waiting.length) return this.settle(runId)

    for (const { nodeId, until } of waiting) {
      const key = `${runId}/${nodeId}`
      if (!this.listening.has(key)) {
        this.listening.set(key, this.deps.engine.listen(runId, nodeId, outcome => {
          this.clear(runId, nodeId)
          void this.track(runId, outcome)
        }, this.signal(runId)))
      }
      if (this.timers.has(key)) continue

      const delay = Math.max(0, Date.parse(until) - this.now())
      this.timers.set(key, setTimeout(() => {
        this.timers.delete(key)
        if (delay > MAX_DELAY) return this.arm(runId)
        // Only the run's owner times it out; the engine itself ignores a run that has finished since.
        if (!this.hold(runId)) return
        this.stopListening(key)
        void this.track(runId, this.deps.engine.timeout(runId, nodeId, this.signal(runId)))
      }, Math.min(delay, MAX_DELAY)))
    }
  }

  private clear(runId: string, nodeId: string) {
    const key = `${runId}/${nodeId}`
    clearTimeout(this.timers.get(key))
    this.timers.delete(key)
    this.stopListening(key)
  }

  // Every timer and listener of the run's waiting nodes.
  private clearRun(runId: string) {
    for (const key of new Set([...this.timers.keys(), ...this.listening.keys()])) if (key.startsWith(`${runId}/`)) this.clear(runId, key.slice(runId.length + 1))
  }

  private stopListening(key: string) {
    this.listening.get(key)?.()
    this.listening.delete(key)
  }
}

// The waits of one fl0 serve, watch or run process, sharing runs with the others on db through leases and the answer, stop and limits mailboxes.
export function processWaits(kind: "serve" | "watch" | "run", db: Db, deps: Omit<HumanWaitsDeps, "leases" | "answers" | "stops" | "changes" | "adopt">): HumanWaits {
  const leases = new RunLeases(db, `${kind}:${process.pid}:${randomUUID().slice(0, 8)}`)

  return new HumanWaits({ ...deps, leases, answers: new RunAnswers(db), stops: new RunStops(db), changes: new RunChanges(db), adopt: kind !== "run", resumeLost: kind !== "run", letGo: kind === "serve" })
}
