import type { Adapter } from "@fl0/adapters"
import type { Engine } from "@fl0/engine"
import type { Flow } from "@fl0/graph"
import { Cron } from "croner"
import type { HumanWaits } from "./waiting.ts"

// Starts one Run and settles when it ends; the signal asks it to stop.
export type StartRun = (flow: Flow, trigger: unknown, signal: AbortSignal) => { runId: string; done: Promise<unknown> }

// Runs started on the engine and looked after by waits: done settles when the run ends or waits on a person,
// so a waiting run frees its ticket and outlives the watcher in fl0.db.
// follow is called before the run goes, to watch its events. waits can stop the run on its own too, as fl0 stop asks.
export function engineRuns(engine: Engine, waits: HumanWaits, follow: (runId: string) => void = () => {}): StartRun {
  return (flow, trigger, signal) => {
    const runId = engine.start(flow, trigger)
    follow(runId)

    return { runId, done: waits.track(runId, engine.run(runId, AbortSignal.any([signal, waits.signal(runId)]))) }
  }
}

// fl0 watch's boot: triggers first, then the runs it left waiting, then polling for answers and lapsed leases.
export async function startWatching(watcher: Watcher, waits: HumanWaits): Promise<number> {
  const count = await watcher.start()
  await waits.resume()
  waits.start()

  return count
}

// Stops new runs and the ones going; runs waiting on a person stay waiting in fl0.db, their leases free for the next process.
export async function stopWatching(watcher: Watcher, waits: HumanWaits): Promise<void> {
  await watcher.stop()
  await waits.close()
}

// Calls tick on each match of a cron expression in local time, until stopped.
export type Schedule = (cron: string, tick: () => void) => { stop: () => void; next: () => Date | null }

export const cronSchedule: Schedule = (cron, tick) => {
  const job = new Cron(cron, tick)

  return { stop: () => job.stop(), next: () => job.nextRun() }
}

export interface WatchOptions {
  flows: Flow[]
  adapters: Record<string, Adapter>
  start: StartRun
  print?: (line: string) => void
  schedule?: Schedule
}

interface ActiveRun {
  runId: string
  flowId: string
  done: Promise<unknown>
}

// The ticket a payload is about, so two Runs never work the same ticket at once.
export function subjectOf(payload: unknown): string | undefined {
  const issue = (payload as { issue?: { key?: unknown } } | null)?.issue
  return typeof issue?.key === "string" ? issue.key : undefined
}

export class Watcher {
  private readonly stops: (() => void)[] = []
  private readonly active = new Map<string, ActiveRun>()
  private readonly unkeyed = new Set<Promise<unknown>>()
  // One per run going, so one can be stopped without the others.
  private readonly controllers = new Map<string, AbortController>()
  private stopping = false
  private readonly print: (line: string) => void

  constructor(private readonly options: WatchOptions) {
    this.print = options.print ?? console.log
  }

  // Every adapter trigger of every Flow, its config parsed by the adapter's own schema before anything is watched.
  async start(): Promise<number> {
    const watches = this.options.flows.flatMap(flow =>
      flow.nodes.flatMap(node => {
        if (node.type !== "trigger" || node.source !== "adapter") return []
        const where = `${flow.id}/${node.id}`
        const adapter = node.adapter ? this.options.adapters[node.adapter] : undefined
        if (!adapter) throw new Error(`${where}: no adapter "${node.adapter ?? ""}"`)
        const trigger = node.event ? adapter.triggers[node.event] : undefined
        if (!trigger) throw new Error(`${where}: adapter ${adapter.id} has no trigger "${node.event ?? ""}"`)
        const config = trigger.config.safeParse(node.config)
        if (!config.success) throw new Error(`${where}: bad config for ${adapter.id} ${node.event}: ${config.error.message}`)
        return [{ flow, adapter, trigger, config: config.data, label: `${where} (${adapter.id} ${node.event})` }]
      }),
    )

    for (const adapter of new Set(watches.map(w => w.adapter))) await adapter.connect()

    for (const w of watches) {
      this.stops.push(w.trigger.watch(w.config, payload => this.fire(w.flow, payload)))
      this.print(`watching ${w.label}`)
    }

    return watches.length + this.startSchedules()
  }

  // A tick while the trigger's last run is still going is skipped, and a tick missed while not watching is never made up.
  private startSchedules(): number {
    const schedule = this.options.schedule ?? cronSchedule
    let count = 0

    for (const flow of this.options.flows) {
      for (const node of flow.nodes) {
        if (node.type !== "trigger" || node.source !== "cron" || !node.cron) continue
        const where = `${flow.id}/${node.id}`
        const job = schedule(node.cron, () => void this.fire(flow, { firedAt: new Date().toISOString(), cron: node.cron }, `cron ${where}`))
        this.stops.push(job.stop)
        this.print(`watching ${where} (cron ${node.cron}, next ${job.next()?.toLocaleString() ?? "never"})`)
        count++
      }
    }

    return count
  }

  // The Run's end, or undefined when none started, so a trigger can wait for its Runs.
  private fire(flow: Flow, payload: unknown, subject = subjectOf(payload)): Promise<unknown> | undefined {
    if (this.stopping) return
    const busy = subject ? this.active.get(subject) : undefined
    if (busy) {
      this.print(`${subject}: run ${busy.runId} (${busy.flowId}) is still going, so ${flow.id} does not start`)
      return
    }

    let started: { runId: string; done: Promise<unknown> }
    const controller = new AbortController()
    try {
      started = this.options.start(flow, payload, controller.signal)
    } catch (err) {
      this.print(`${flow.id}: could not start a run: ${(err as Error).message}`)
      return
    }
    const done = started.done
      .catch(err => this.print(`${flow.id}: run ${started.runId} failed: ${(err as Error).message}`))
      .finally(() => {
        if (subject && this.active.get(subject)?.runId === started.runId) this.active.delete(subject)
        this.unkeyed.delete(done)
        this.controllers.delete(started.runId)
      })
    this.controllers.set(started.runId, controller)
    if (subject) this.active.set(subject, { runId: started.runId, flowId: flow.id, done })
    else this.unkeyed.add(done)
    this.print(`${flow.id}: started run ${started.runId}${subject ? ` for ${subject}` : ""}`)
    return done
  }

  running(): { subject: string; runId: string; flowId: string }[] {
    return [...this.active].map(([subject, r]) => ({ subject, runId: r.runId, flowId: r.flowId }))
  }

  // Stops one run going here, leaving the others; false when it isn't one of them.
  stopRun(runId: string, reason: string): boolean {
    const controller = this.controllers.get(runId)
    controller?.abort(reason)

    return controller !== undefined
  }

  // Stops watching first so nothing new starts, then asks the Runs to stop and waits for them.
  async stop(): Promise<void> {
    this.stopping = true
    for (const stop of this.stops.splice(0)) stop()
    for (const controller of this.controllers.values()) controller.abort("fl0 watch stopped")
    await Promise.allSettled([...[...this.active.values()].map(r => r.done), ...this.unkeyed])
  }
}
