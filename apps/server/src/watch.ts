import { createHash } from "node:crypto"
import { NOT_STARTED, processMemory, type Adapter, type TriggerMemory } from "@fl0/adapters"
import type { FlowVersions, WatcherKind, WatcherLevel, WatcherLine } from "@fl0/db"
import type { Engine } from "@fl0/engine"
import type { Flow } from "@fl0/graph"
import { Cron } from "croner"
import { maskSecrets } from "./mask.ts"
import { startRun } from "./start-run.ts"
import type { HumanWaits } from "./waiting.ts"

// Starts one Run and settles when it ends; the signal asks it to stop.
export type StartRun = (flow: Flow, trigger: unknown, signal: AbortSignal) => { runId: string; done: Promise<unknown> }

// Runs started on the engine and looked after by waits: done settles when the run ends or waits on a person,
// so a waiting run frees its ticket and outlives the watcher in fl0.db.
// follow is called before the run goes, to watch its events. waits can stop the run on its own too, as fl0 stop asks.
export function engineRuns(engine: Engine, waits: HumanWaits, versions: FlowVersions, follow: (runId: string) => void = () => {}): StartRun {
  return (flow, trigger, signal) => {
    const runId = startRun(engine, versions, flow, trigger)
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

// The schedule's most recent tick at or before a time, in local time like the schedule itself.
export function lastTick(cron: string, now: Date): Date | undefined {
  // croner leaves out a tick exactly at its reference, so look from just after.
  return new Cron(cron, { paused: true }).previousRuns(1, new Date(now.getTime() + 1))[0]
}

export interface WatchOptions {
  flows: Flow[]
  adapters: Record<string, Adapter>
  start: StartRun
  print?: (line: string) => void
  schedule?: Schedule
  // Each trigger's memory, by its scope; without it a trigger remembers only while the process lives.
  memory?: (scope: string) => TriggerMemory
  // The clock cron triggers read, so tests can set it.
  now?: () => Date
  // Stops one run as fl0 stop does, so a cancelRunning trigger's run ends on its error port; without it the run's signal is aborted.
  stop?: (runId: string, reason: string) => Promise<void>
  // Keeps each line for the Logs page; false means a line with its reason is already kept, so it isn't printed again.
  record?: (line: WatcherLine) => boolean | void
  // Hides secrets in what it prints and keeps, as fl0 config masks them; without it, only secrets of a known shape.
  mask?: (text: string) => string
}

// A poll error seen again after this long without it starts a new outage.
const OUTAGE_GAP_MS = 60 * 60 * 1000

// What a trigger does with an event for a ticket, or a tick, whose last run is still going.
type Overlap = "skip" | "queueLatest" | "cancelRunning"
interface Trigger {
  id: string
  overlap?: Overlap
}

// Names a trigger's memory: its place in the Flow and what it watches, so a changed config starts from a new baseline.
export function memoryScope(flowId: string, nodeId: string, adapter: string, event: string, config: unknown): string {
  const sorted = (value: unknown): unknown =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, sorted(v)]))
      : value
  const hash = createHash("sha256").update(JSON.stringify(sorted(config))).digest("hex").slice(0, 12)

  return `${flowId}/${nodeId}/${adapter}/${event}/${hash}`
}

// Keeps one key per cron trigger: the tick it last fired for.
function lastFired(memory: TriggerMemory, tick: Date) {
  const key = tick.toISOString()
  const older = memory.keys().filter(k => k !== key)
  memory.add([key])
  memory.forget(older)
}

// A Run its Flow had no room for yet: started, oldest first, as the Flow's Runs end.
interface QueuedRun {
  flow: Flow
  payload: unknown
  subject?: string
  // The ticket whose run it waits to end, rather than for room under maxRuns.
  after?: string
  // Kept by queueLatest or cancelRunning, so it waits for its ticket rather than being turned away when another run takes it.
  kept?: boolean
  settle: (end: unknown) => void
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
  // Each run's own, which stop() aborts; fl0 stop reaches a single run through HumanWaits instead.
  private readonly controllers = new Map<string, AbortController>()
  // How many Runs of each Flow are going, and the ones waiting for room under its policy.maxRuns.
  private readonly going = new Map<string, number>()
  private readonly queued = new Map<string, QueuedRun[]>()
  // Runs a cancelRunning trigger has asked to stop, so a later event doesn't ask again.
  private readonly replacing = new Set<string>()
  private stopping = false
  private readonly print: (line: string) => void

  constructor(private readonly options: WatchOptions) {
    this.print = options.print ?? console.log
  }

  // Prints a line and keeps it for the Logs page; a line already kept for its reason is neither kept nor printed again.
  private note(level: WatcherLevel, kind: WatcherKind, raw: string, about: Partial<WatcherLine> = {}) {
    const message = (this.options.mask ?? maskSecrets)(raw)
    const now = this.options.now ?? (() => new Date())
    if (this.options.record?.({ at: now().getTime(), level, kind, message, ...about }) === false) return
    this.print(message)
  }

  // Each trigger's last poll error and when it was last seen, so one outage is kept once but a later one is kept again.
  private readonly pollErrors = new Map<string, { text: string; at: number }>()

  // A trigger that failed to poll, kept once per outage so a tracker that is down doesn't fill the log.
  // It is tied to a Flow and trigger when exactly one watched trigger uses that adapter and event.
  pollFailed(adapter: string, source: string, error: unknown) {
    const text = (this.options.mask ?? maskSecrets)(error instanceof Error ? error.message : String(error))
    const at = (this.options.now ?? (() => new Date()))().getTime()
    const key = `${adapter}:${source}`
    const last = this.pollErrors.get(key)
    this.pollErrors.set(key, { text, at })
    if (last?.text === text && at - last.at < OUTAGE_GAP_MS) return

    const watching = this.options.flows.flatMap(flow => flow.nodes
      .filter(node => node.type === "trigger" && node.source === "adapter" && node.adapter === adapter && node.event === source)
      .map(node => ({ flowId: flow.id, trigger: node.id })))
    const one = watching.length === 1 ? watching[0]! : undefined
    const where = one ? `${one.flowId}/${one.trigger} (${adapter} ${source})` : `${adapter} ${source}`

    this.note("warn", "poll-failed", `${where} failed to poll: ${text}`, one ?? {})
  }

  // The trigger's memory, told too where to report a ticket its queue skipped.
  private memoryFor(scope: string, flowId: string, trigger: string): TriggerMemory | undefined {
    const base = this.options.memory?.(scope)
    if (!this.options.record) return base
    const kept = base ?? processMemory()

    return {
      primed: () => kept.primed(), has: key => kept.has(key), add: keys => kept.add(keys), forget: keys => kept.forget(keys), keys: () => kept.keys(),
      skipped: (ticket, reason) => this.note("warn", "queue-skip", `${flowId}: queue skipped ${ticket}: ${reason.text}`, { flowId, trigger, ticket, reason: reason.key }),
    }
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
        const scope = memoryScope(flow.id, node.id, adapter.id, node.event!, config.data)

        return [{ flow, node, adapter, trigger, config: config.data, scope, label: `${where} (${adapter.id} ${node.event})` }]
      }),
    )

    for (const adapter of new Set(watches.map(w => w.adapter))) await adapter.connect()

    for (const w of watches) {
      this.stops.push(w.trigger.watch(w.config, payload => this.fire(w.flow, w.node, payload), this.memoryFor(w.scope, w.flow.id, w.node.id)))
      this.note("info", "watching", `watching ${w.label}`, { flowId: w.flow.id, trigger: w.node.id })
    }

    return watches.length + this.startSchedules()
  }

  // A tick while the trigger's last run is still going is skipped; one missed while not watching is made up only within the trigger's catchupMin.
  private startSchedules(): number {
    const schedule = this.options.schedule ?? cronSchedule
    const now = this.options.now ?? (() => new Date())
    let count = 0

    for (const flow of this.options.flows) {
      for (const node of flow.nodes) {
        if (node.type !== "trigger" || node.source !== "cron" || !node.cron) continue
        const cron = node.cron
        const where = `${flow.id}/${node.id}`
        const memory = this.options.memory?.(memoryScope(flow.id, node.id, "cron", "tick", { cron }))
        // Remembers a tick as the trigger's last once it is run or skipped for a Run still going; one the stopping watcher never ran is offered again.
        const fire = (tick: Date | undefined, payload: object) => {
          const done = this.fire(flow, node, { firedAt: now().toISOString(), cron, ...payload }, `cron ${where}`)
          if (!memory || !tick || (!done && this.stopping)) return
          lastFired(memory, tick)
          void done?.then(end => end === NOT_STARTED && memory.forget([tick.toISOString()]))
        }

        if (memory) this.catchUp(memory, cron, node.catchupMin, now(), where, fire)
        const job = schedule(cron, () => fire(lastTick(cron, now()), {}))
        this.stops.push(job.stop)
        this.note("info", "watching", `watching ${where} (cron ${cron}, next ${job.next()?.toLocaleString() ?? "never"})`, { flowId: flow.id, trigger: node.id })
        count++
      }
    }

    return count
  }

  // Only the latest missed tick is made up, and a trigger's first start makes up none: nothing shows it missed one.
  private catchUp(memory: TriggerMemory, cron: string, catchupMin: number | undefined, now: Date, where: string, fire: (tick: Date, payload: object) => void) {
    const tick = lastTick(cron, now)
    const fired = memory.keys().sort().at(-1)
    const due = memory.primed() && catchupMin !== undefined && tick && (!fired || tick.toISOString() > fired) && now.getTime() - tick.getTime() <= catchupMin * 60_000
    if (!tick || !due) {
      // Moving on keeps a tick already passed from being made up when catchupMin is added later.
      if (!tick) memory.add([])
      else if (!fired || tick.toISOString() > fired) lastFired(memory, tick)

      return
    }
    this.print(`${where}: catching up the tick missed at ${tick.toLocaleString()}`)
    fire(tick, { tick: tick.toISOString(), catchup: true })
  }

  // The Run's end, or undefined when none was taken on, so a trigger can wait for its Runs.
  // A Run past its Flow's maxRuns is taken on and queued; its end is NOT_STARTED if the watcher stops first.
  private fire(flow: Flow, trigger: Trigger, payload: unknown, subject = subjectOf(payload)): Promise<unknown> | undefined {
    if (this.stopping) return
    const busy = subject ? this.active.get(subject) : undefined
    const older = subject ? this.queued.get(flow.id)?.find(q => q.subject === subject) : undefined
    const overlap = trigger.overlap ?? "skip"
    if (subject && overlap !== "skip" && (busy || older)) return this.keepNewest(flow, trigger, overlap, payload, subject, busy, older)
    if (busy) {
      this.print(`${subject}: run ${busy.runId} (${busy.flowId}) is still going, so ${flow.id} does not start`)
      return
    }
    if (subject && this.waiting(subject)) return

    const limit = flow.policy.maxRuns
    if (limit === undefined || (this.going.get(flow.id) ?? 0) < limit) return this.begin(flow, payload, subject)

    const line = this.queued.get(flow.id) ?? []
    const done = new Promise<unknown>(settle => line.push({ flow, payload, subject, settle }))
    this.queued.set(flow.id, line)
    this.print(`${flow.id}: ${limit} of ${limit} runs going, so ${subject ? `the run for ${subject}` : "a run"} waits (${line.length} waiting)`)

    return done
  }

  // Keeps one waiting event per ticket and Flow, the newest, to start once the ticket's run ends; cancelRunning also stops that run.
  private keepNewest(flow: Flow, trigger: Trigger, overlap: Overlap, payload: unknown, subject: string, busy?: ActiveRun, older?: QueuedRun): Promise<unknown> {
    let settle!: (end: unknown) => void
    const done = new Promise<unknown>(s => (settle = s))
    if (older) {
      // The replaced event counts as handled, so its trigger doesn't offer it again in place of this one.
      older.settle(undefined)
      older.payload = payload
      older.settle = settle
      older.kept = true
      if (busy) older.after = subject
    } else {
      const line = this.queued.get(flow.id) ?? []
      line.push({ flow, payload, subject, after: subject, kept: true, settle })
      this.queued.set(flow.id, line)
    }
    const instead = older ? ", in place of an older one" : ""

    if (!busy) this.print(`${subject}: ${flow.id} runs from the newest event when it has room${instead}`)
    else if (overlap === "queueLatest") this.print(`${subject}: run ${busy.runId} (${busy.flowId}) is still going, so ${flow.id} runs next from the newest event${instead}`)
    // A trigger's overlap governs its own Flow's runs only; another Flow's run on the ticket is left to finish.
    else if (busy.flowId !== flow.id) this.print(`${subject}: run ${busy.runId} (${busy.flowId}) is another Flow's, so ${flow.id} runs next from the newest event rather than stopping it${instead}`)
    else if (this.replacing.has(busy.runId)) this.print(`${subject}: run ${busy.runId} (${busy.flowId}) is stopping, so ${flow.id} starts from the newest event${instead}`)
    else {
      this.print(`${subject}: stopping run ${busy.runId} (${busy.flowId}) so ${flow.id} starts from the new event`)
      this.replacing.add(busy.runId)
      const reason = `replaced by a newer event (${flow.id}/${trigger.id})`
      if (this.options.stop) void this.options.stop(busy.runId, reason).catch(err => this.print(`${subject}: could not stop run ${busy.runId}: ${(err as Error).message}`))
      else this.controllers.get(busy.runId)?.abort(reason)
    }

    return done
  }

  private waiting(subject: string): boolean {
    return [...this.queued.values()].some(line => line.some(q => q.subject === subject))
  }

  // Starts the Run now. A Run that can't start is reported once and counts as over, so its trigger doesn't offer it again.
  private begin(flow: Flow, payload: unknown, subject?: string): Promise<unknown> {
    let started: { runId: string; done: Promise<unknown> }
    const controller = new AbortController()
    try {
      started = this.options.start(flow, payload, controller.signal)
    } catch (err) {
      this.note("error", "start-failed", `${flow.id}: could not start a run: ${(err as Error).message}`, { flowId: flow.id, ...(subject && { ticket: subject }) })

      return Promise.resolve()
    }
    this.going.set(flow.id, (this.going.get(flow.id) ?? 0) + 1)
    const done = started.done
      .catch(err => this.note("error", "run-failed", `${flow.id}: run ${started.runId} failed: ${(err as Error).message}`, { flowId: flow.id, runId: started.runId, ...(subject && { ticket: subject }) }))
      .finally(() => {
        if (subject && this.active.get(subject)?.runId === started.runId) this.active.delete(subject)
        this.unkeyed.delete(done)
        this.controllers.delete(started.runId)
        this.replacing.delete(started.runId)
        this.going.set(flow.id, (this.going.get(flow.id) ?? 1) - 1)
        // Events kept for this ticket now wait only for room, which the Flow that freed it gives out first, oldest first.
        const freed = subject && !this.active.has(subject) ? [...this.queued.values()].flat().filter(q => q.after === subject) : []
        for (const q of freed) q.after = undefined
        for (const flowId of new Set([flow.id, ...freed.map(q => q.flow.id)])) this.next(flowId)
      })
    this.controllers.set(started.runId, controller)
    if (subject) this.active.set(subject, { runId: started.runId, flowId: flow.id, done })
    else this.unkeyed.add(done)
    this.note("info", "started", `${flow.id}: started run ${started.runId}${subject ? ` for ${subject}` : ""}`, { flowId: flow.id, runId: started.runId, ...(subject && { ticket: subject }) })

    return done
  }

  // Gives the Flow's room to its oldest waiting Runs, skipping any whose ticket another Flow has since taken up.
  private next(flowId: string) {
    const line = this.queued.get(flowId) ?? []
    for (let i = 0; !this.stopping && i < line.length;) {
      const q = line[i]!
      // One kept for a ticket whose run is going waits for that run, not for room.
      if (q.after) {
        i++
        continue
      }
      const limit = q.flow.policy.maxRuns
      if (limit !== undefined && (this.going.get(flowId) ?? 0) >= limit) return
      // A kept event whose ticket another run took first waits for that run too.
      if (q.kept && q.subject && this.active.has(q.subject)) {
        q.after = q.subject
        i++
        continue
      }
      line.splice(i, 1)
      if (q.subject && this.active.has(q.subject)) q.settle(NOT_STARTED)
      else void this.begin(q.flow, q.payload, q.subject).then(q.settle)
    }
  }

  running(): { subject: string; runId: string; flowId: string }[] {
    return [...this.active].map(([subject, r]) => ({ subject, runId: r.runId, flowId: r.flowId }))
  }

  // Stops watching first so nothing new starts, then asks the Runs to stop and waits for them.
  async stop(): Promise<void> {
    this.stopping = true
    for (const stop of this.stops.splice(0)) stop()
    // What never got its turn is handed back, so a trigger with a memory offers it again on the next start.
    for (const line of this.queued.values()) for (const q of line.splice(0)) q.settle(NOT_STARTED)
    for (const controller of this.controllers.values()) controller.abort("fl0 watch stopped")
    await Promise.allSettled([...[...this.active.values()].map(r => r.done), ...this.unkeyed])
  }
}
