import { createHash } from "node:crypto"
import { NOT_STARTED, processMemory, type Adapter, type TriggerMemory } from "@fl0/adapters"
import type { FlowVersions, WatcherKind, WatcherLevel, WatcherLine } from "@fl0/db"
import type { Engine } from "@fl0/engine"
import { isSubflow, type Flow } from "@fl0/graph"
import type { FlowEntry, FlowSource } from "./flows.ts"
import { Cron } from "croner"
import { maskSecrets } from "./mask.ts"
import { startRun, type FolderLimitsAt } from "./start-run.ts"
import { resetText, type LimitInForce } from "./usage-limits.ts"
import type { HumanWaits } from "./waiting.ts"

// Starts one Run and settles when it ends; the signal asks it to stop.
export type StartRun = (flow: Flow, trigger: unknown, signal: AbortSignal) => { runId: string; done: Promise<unknown> }

// Runs started on the engine and looked after by waits: done settles when the run ends or waits on a person,
// so a waiting run frees its ticket and outlives the watcher in fl0.db.
// follow is called before the run goes, to watch its events. waits can stop the run on its own too, as fl0 stop asks.
export function engineRuns(engine: Engine, waits: HumanWaits, versions: FlowVersions, follow: (runId: string) => void = () => {}, folder?: FolderLimitsAt): StartRun {
  return (flow, trigger, signal) => {
    const runId = startRun(engine, versions, flow, trigger, folder)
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

// Stops new runs and the ones going; runs waiting on a person, or for a usage limit's reset, stay waiting in fl0.db, their leases free for the next process.
export async function stopWatching(watcher: Watcher, waits: HumanWaits): Promise<void> {
  waits.letGoPaused("fl0 watch stopped")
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
  // A fixed set of Flows, or a source read again whenever a Flow may have changed.
  flows?: Flow[]
  source?: FlowSource
  // Why a valid Flow is not watched, if it isn't.
  refuse?: (flow: Flow) => string | undefined
  // Called with each version the watcher takes on, so it is history whether or not a run starts on it.
  seen?: (flow: Flow) => void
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
  // Whether a Flow's triggers may start Runs, read at each one so a switch takes effect without a restart (ADR 0023).
  enabled?: (flowId: string) => boolean
  // The usage limit that would stop a Run of the Flow now, if any: its triggers start none until the reset (ADR 0036).
  limited?: (flow: Flow) => LimitInForce | undefined
  // How often, in ms, a switched-off Flow's switch, or a usage limit, is read again, so its held queue starts once it is on; 5 s when left out.
  switchPollMs?: number
  // Called as each Run its triggers started ends, before the Flow's next queued Run starts, so it can switch the Flow off (ADR 0034).
  afterRunEnd?: (flow: Flow, runId: string) => void
}

// A poll error seen again after this long without it starts a new outage.
const OUTAGE_GAP_MS = 60 * 60 * 1000

// What a trigger does with an event for a ticket, or a tick, whose last run is still going.
type Overlap = "skip" | "queueLatest" | "cancelRunning"
interface Trigger {
  id: string
  source?: string
  overlap?: Overlap
  // A queue trigger offers again on its own what it wasn't given, and reads any Run's end as the ticket worked.
  offersAgain?: boolean
}

// Names a trigger's memory: its place in the Flow and what it watches, so a changed config starts from a new baseline.
// The same value with its object keys in order, so two configs differing only in key order are one.
function sortedKeys(value: unknown): unknown {
  return value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, sortedKeys(v)]))
    : value
}

export function memoryScope(flowId: string, nodeId: string, adapter: string, event: string, config: unknown): string {
  const hash = createHash("sha256").update(JSON.stringify(sortedKeys(config))).digest("hex").slice(0, 12)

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
  flowId: string
  payload: unknown
  subject?: string
  // The ticket whose run it waits to end, rather than for room under maxRuns.
  after?: string
  // Kept by queueLatest or cancelRunning, so it waits for its ticket rather than being turned away when another run takes it.
  kept?: boolean
  // The cron trigger whose tick it is, held for a usage limit: only its latest is.
  tick?: string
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

type TriggerNode = Extract<Flow["nodes"][number], { type: "trigger" }>

// One trigger of a Flow as its file has it, ready to start; two with the same key are the same trigger.
interface TriggerSpec {
  node: TriggerNode
  key: string
  // What it watches, as the line saying what changed shows it.
  what: string
  adapter?: Adapter
  // `alive` turns false once the trigger is stopped, so a late callback from it starts nothing.
  start: (alive: () => boolean) => { stop: () => void; line: string }
}

interface HeldTrigger {
  nodeId: string
  what: string
  stop: () => void
}

// The last version of a Flow that validated, which new Runs start on, and its triggers as started.
interface HeldFlow {
  flow: Flow
  triggers: Map<string, HeldTrigger>
  // A trigger failed to start, so the same file is tried again on the next reload.
  incomplete?: boolean
}

export class Watcher {
  private readonly held = new Map<string, HeldFlow>()
  // The last line said about each Flow's file, so a bad save is reported once.
  private readonly reported = new Map<string, string>()
  private readonly connected = new Set<Adapter>()
  // Memories of triggers that carry theirs, by place rather than config, so a replacement trigger keeps them.
  private readonly carried = new Map<string, TriggerMemory>()
  private reloading: Promise<void> = Promise.resolve()
  private unsubscribe?: () => void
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
  // Flows already said to be switched off, so a skip is said once per time it is switched off.
  private readonly off = new Set<string>()
  // Flows whose triggers wait for a usage limit's reset.
  private readonly limited = new Set<string>()
  private offTimer?: ReturnType<typeof setInterval>
  // The last error reading each Flow's switch, so a failing read is said once.
  private readonly switchErrors = new Map<string, string>()
  private readonly print: (line: string) => void

  constructor(private readonly options: WatchOptions) {
    this.print = options.print ?? console.log
  }

  // Prints a line and keeps it for the Logs page; a line already kept for its reason is neither kept nor printed again.
  private note(level: WatcherLevel, kind: WatcherKind, raw: string, about: Partial<WatcherLine> = {}) {
    const message = (this.options.mask ?? maskSecrets)(raw)
    const now = this.options.now ?? (() => new Date())
    let kept: boolean | void
    // A line that can't be kept is printed instead, so a failing database can't stop the watcher through its own log.
    try {
      kept = this.options.record?.({ at: now().getTime(), level, kind, message, ...about })
    } catch {
      kept = undefined
    }
    if (kept === false) return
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

    const watching = [...this.held.values()].map(h => h.flow).flatMap(flow => flow.nodes
      .filter(node => node.type === "trigger" && node.source === "adapter" && node.adapter === adapter && node.event === source)
      .map(node => ({ flowId: flow.id, trigger: node.id })))
    const one = watching.length === 1 ? watching[0]! : undefined
    const where = one ? `${one.flowId}/${one.trigger} (${adapter} ${source})` : `${adapter} ${source}`

    this.note("warn", "poll-failed", `${where} failed to poll: ${text}`, one ?? {})
  }

  // The trigger's memory, told too where to report a ticket its queue skipped.
  private memoryFor(base: TriggerMemory | undefined, flowId: string, trigger: string): TriggerMemory | undefined {
    if (!this.options.record) return base
    const kept = base ?? processMemory()

    return {
      primed: () => kept.primed(), has: key => kept.has(key), add: keys => kept.add(keys), forget: keys => kept.forget(keys), keys: () => kept.keys(),
      skipped: (ticket, reason) => this.note("warn", "queue-skip", `${flowId}: queue skipped ${ticket}: ${reason.text}`, { flowId, trigger, ticket, reason: reason.key }),
    }
  }

  // Every adapter and cron trigger of every Flow, each adapter trigger's config parsed by its own schema before anything is watched.
  async start(): Promise<number> {
    // Subscribed first, so a save during the first read is read again after it.
    this.unsubscribe = this.options.source?.onChange?.(() => void this.reload(), line => this.print(line))
    const first = this.entries().then(entries => this.take(entries, true))
    this.reloading = first.catch(() => {})
    try {
      await first
    } catch (err) {
      this.unsubscribe?.()
      throw err
    }

    return [...this.held.values()].reduce((n, h) => n + h.triggers.size, 0)
  }

  // Reads the Flows again and starts, stops or replaces triggers to match; a bad file never stops the watcher.
  reload(): Promise<void> {
    const next = this.reloading
      .then(async () => {
        if (!this.stopping) await this.take(await this.entries(), false)
      })
      .catch(err => this.print(`could not read the Flows: ${(err as Error).message}`))
    this.reloading = next

    return next
  }

  private async entries(): Promise<FlowEntry[]> {
    if (this.options.source) return this.options.source.list()

    return (this.options.flows ?? []).map(flow => ({ id: flow.id, file: "", ok: true as const, flow }))
  }

  // On the first take a bad trigger throws, as fl0 watch has always refused to start on one; later it is reported and the old version kept.
  private async take(entries: FlowEntry[], first: boolean): Promise<void> {
    const plans: { flow: Flow; specs: TriggerSpec[] }[] = []
    const present = new Set<string>()
    for (const entry of entries) {
      present.add(entry.id)
      const held = this.held.get(entry.id)
      if (!entry.ok) {
        this.invalid(entry, held)
        continue
      }
      // Held Flows are found by their file's name, so a file holding another Flow's id would be read as a different Flow.
      if (entry.flow.id !== entry.id) {
        this.once(entry.id, `✗ ${entry.id}.json holds Flow "${entry.flow.id}", so it is not watched`)
        continue
      }
      // A subflow Node runs a Subflow; its triggers never do, even ones armed before it became one.
      if (isSubflow(entry.flow)) {
        if (held) this.drop(entry.id, held)
        continue
      }
      const refused = this.options.refuse?.(entry.flow)
      if (refused) {
        this.once(entry.id, refused)
        continue
      }
      if (held && !held.incomplete && JSON.stringify(held.flow) === JSON.stringify(entry.flow)) {
        this.reported.delete(entry.id)
        continue
      }
      try {
        plans.push({ flow: entry.flow, specs: this.specs(entry.flow) })
      } catch (err) {
        if (first) throw err
        this.once(entry.id, `✗ ${(err as Error).message}; ${held ? `still using v${held.flow.version}` : "not watched"}`)
      }
    }

    const ready: typeof plans = []
    for (const plan of plans) {
      try {
        for (const adapter of new Set(plan.specs.flatMap(s => s.adapter ?? []))) {
          if (this.connected.has(adapter)) continue
          await adapter.connect()
          this.connected.add(adapter)
        }
        ready.push(plan)
      } catch (err) {
        if (first) throw err
        this.once(plan.flow.id, `✗ ${plan.flow.id}: ${(err as Error).message}`)
      }
    }
    if (this.stopping) return

    for (const [id, held] of this.held) if (!present.has(id)) this.drop(id, held)
    for (const { flow, specs } of ready) this.adopt(flow, specs)
  }

  private invalid(entry: Extract<FlowEntry, { ok: false }>, held?: HeldFlow) {
    const issue = entry.issues[0]
    const why = issue ? `${issue.path ? `${issue.path}: ` : ""}${issue.message}` : "not valid"
    this.once(entry.id, held
      ? `✗ ${entry.id} on disk does not validate (${why}); still using v${held.flow.version}`
      : `✗ ${entry.id} is not valid, so it is not watched; see pnpm fl0 validate`)
  }

  // A failed history write is said, and costs the Flow none of its triggers.
  private record(flow: Flow) {
    try {
      this.options.seen?.(flow)
    } catch (err) {
      this.print(`${flow.id}: could not record v${flow.version} in its history: ${(err as Error).message}`)
    }
  }

  // The Flow as its file has it now, so a Run starts on a save the folder watch has not yet reported; its triggers follow on the reload this asks for.
  private current(flowId: string): Flow | undefined {
    const held = this.held.get(flowId)
    if (!held || !this.options.source?.read) return held?.flow
    let entry: FlowEntry | undefined
    try {
      entry = this.options.source.read(flowId)
    } catch (err) {
      this.once(flowId, `✗ ${flowId}: could not read its file (${(err as Error).message}); still using v${held.flow.version}`)
      return held.flow
    }
    // A file gone starts nothing more; the reload drops the Flow.
    if (!entry) {
      void this.reload()
      return undefined
    }
    if (!entry.ok) {
      this.invalid(entry, held)
      return held.flow
    }
    if (entry.flow.id !== flowId || this.options.refuse?.(entry.flow) || JSON.stringify(entry.flow) === JSON.stringify(held.flow)) return held.flow
    // A version whose triggers the reload would refuse is not run either.
    try {
      this.specs(entry.flow)
    } catch (err) {
      this.once(flowId, `✗ ${(err as Error).message}; still using v${held.flow.version}`)
      return held.flow
    }
    held.flow = entry.flow
    held.incomplete = true
    this.reported.delete(flowId)
    this.record(entry.flow)
    this.print(`${flowId}: v${entry.flow.version} read from its file for this run`)
    void this.reload()

    return entry.flow
  }

  private once(id: string, line: string) {
    if (this.reported.get(id) === line) return
    this.reported.set(id, line)
    this.print(line)
  }

  // The Flow's triggers, each checked against its adapter; throws on the first that can't be watched.
  private specs(flow: Flow): TriggerSpec[] {
    return flow.nodes.flatMap((node): TriggerSpec[] => {
      if (node.type !== "trigger") return []
      const where = `${flow.id}/${node.id}`
      const overlap = node.overlap ? `, ${node.overlap}` : ""
      if (node.source === "cron" && node.cron) {
        const cron = node.cron
        const key = JSON.stringify([node.id, "cron", cron, node.catchupMin ?? null, node.overlap ?? null])

        return [{ node, key, what: `cron "${cron}"${overlap}`, start: alive => this.startCron(flow.id, node, cron, alive) }]
      }
      if (node.source !== "adapter") return []
      const adapter = node.adapter ? this.options.adapters[node.adapter] : undefined
      if (!adapter) throw new Error(`${where}: no adapter "${node.adapter ?? ""}"`)
      const event = node.event ?? ""
      const trigger = adapter.triggers[event]
      if (!trigger) throw new Error(`${where}: adapter ${adapter.id} has no trigger "${event}"`)
      const parsed = trigger.config.safeParse(node.config)
      if (!parsed.success) throw new Error(`${where}: bad config for ${adapter.id} ${event}: ${parsed.error.message}`)
      const config = parsed.data as unknown
      const shown = Object.entries(sortedKeys(config) as Record<string, unknown>).map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : String(v)}`)
      const key = JSON.stringify([node.id, adapter.id, event, sortedKeys(config), node.overlap ?? null])
      const scope = memoryScope(flow.id, node.id, adapter.id, event, config)
      const place = `${flow.id}/${node.id}/${adapter.id}/${event}`
      const memory = () => {
        if (!trigger.carryMemory) return this.memoryFor(this.options.memory?.(scope), flow.id, node.id)
        // Kept wrapped, so a replacement trigger is handed the very same memory.
        const kept = this.carried.get(place) ?? this.memoryFor(processMemory(), flow.id, node.id)!
        this.carried.set(place, kept)

        return kept
      }

      return [{
        node, key, adapter,
        what: `${adapter.id} ${event}${shown.length ? ` (${shown.join(", ")})` : ""}${overlap}`,
        start: alive => ({ stop: trigger.watch(config, payload => (alive() ? this.fire(flow.id, { ...node, offersAgain: trigger.carryMemory === true }, payload) : undefined), memory(), { flowId: flow.id }), line: `(${adapter.id} ${event})` }),
      }]
    })
  }

  // Starts the triggers the Flow's new version adds or changes and stops the ones it drops or changes; the rest go on as they were.
  private adopt(flow: Flow, specs: TriggerSpec[]) {
    const held = this.held.get(flow.id)
    const old = held?.triggers ?? new Map<string, HeldTrigger>()
    const triggers = new Map<string, HeldTrigger>()
    for (const spec of specs) {
      const same = old.get(spec.key)
      if (same) triggers.set(spec.key, same)
    }
    const stopped = [...old].filter(([key]) => !triggers.has(key)).map(([, t]) => t)
    for (const t of stopped) t.stop()
    // Runs started from here on, by any trigger, take this version.
    this.held.set(flow.id, { flow, triggers })
    this.reported.delete(flow.id)
    this.record(flow)

    const started: HeldTrigger[] = []
    for (const spec of specs) {
      if (triggers.has(spec.key)) continue
      let live = true
      let begun: { stop: () => void; line: string }
      try {
        begun = spec.start(() => live && !this.stopping)
      } catch (err) {
        this.held.get(flow.id)!.incomplete = true
        this.print(`✗ ${flow.id}/${spec.node.id}: could not start watching: ${(err as Error).message}; tried again on the next change`)
        continue
      }
      const t = { nodeId: spec.node.id, what: spec.what, stop: () => ((live = false), begun.stop()) }
      triggers.set(spec.key, t)
      started.push(t)
      if (!held) this.note("info", "watching", `watching ${flow.id}@v${flow.version}/${spec.node.id} ${begun.line}`, { flowId: flow.id, trigger: spec.node.id })
    }
    // A raised maxRuns gives the Runs waiting their room now, not when one ends.
    this.next(flow.id)
    if (!held && !specs.length) this.print(`watching ${flow.id}@v${flow.version} (no adapter or cron trigger)`)
    if (!held) return

    const nodes = [...new Set([...stopped, ...started].map(t => t.nodeId))]
    const changes = nodes.map(nodeId => {
      const before = stopped.filter(t => t.nodeId === nodeId).map(t => t.what).join(", ")
      const after = started.filter(t => t.nodeId === nodeId).map(t => t.what).join(", ")
      if (before && after) return `${nodeId}: ${before} → ${after}`

      return after ? `added ${nodeId} (${after})` : `removed ${nodeId}`
    })
    this.print(`${flow.id}: now v${flow.version} (${changes.join("; ") || "triggers unchanged"})`)
  }

  // A Flow whose file is gone: its triggers stop and its waiting Runs are handed back, while the ones going carry on.
  private drop(id: string, held: HeldFlow) {
    for (const t of held.triggers.values()) t.stop()
    this.held.delete(id)
    this.reported.delete(id)
    for (const q of this.queued.get(id)?.splice(0) ?? []) q.settle(NOT_STARTED)
    const n = this.going.get(id) ?? 0
    this.print(`${id} removed; no longer watched (${n} run${n === 1 ? " going carries" : "s going carry"} on)`)
  }

  // A tick while the trigger's last run is still going is skipped; one missed while not watching is made up only within the trigger's catchupMin.
  private startCron(flowId: string, node: TriggerNode, cron: string, alive: () => boolean): { stop: () => void; line: string } {
    const schedule = this.options.schedule ?? cronSchedule
    const now = this.options.now ?? (() => new Date())
    const where = `${flowId}/${node.id}`
    const memory = this.options.memory?.(memoryScope(flowId, node.id, "cron", "tick", { cron }))
    // Remembers a tick as the trigger's last once it is run or skipped for a Run still going; one the stopping watcher never ran is offered again.
    const fire = (tick: Date | undefined, payload: object) => {
      if (!alive()) return
      const done = this.fire(flowId, node, { firedAt: now().toISOString(), cron, ...payload }, `cron ${where}`)
      if (!memory || !tick || (!done && this.stopping)) return
      lastFired(memory, tick)
      void done?.then(end => end === NOT_STARTED && memory.forget([tick.toISOString()]))
    }

    if (memory) this.catchUp(memory, cron, node.catchupMin, now(), where, fire)
    const job = schedule(cron, () => fire(lastTick(cron, now()), {}))

    return { stop: job.stop, line: `(cron ${cron}, next ${job.next()?.toLocaleString() ?? "never"})` }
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
  private fire(flowId: string, trigger: Trigger, payload: unknown, subject = subjectOf(payload)): Promise<unknown> | undefined {
    // The newest version that validated, so its maxRuns counts; a Flow dropped meanwhile starts nothing.
    if (this.stopping) return
    // An event is handed back so its trigger offers it again once the Flow is on; a tick is let go, so a paused cron Flow catches up no burst.
    if (!this.switchedOn(flowId)) return trigger.source === "cron" || trigger.offersAgain ? undefined : Promise.resolve(NOT_STARTED)
    const flow = this.current(flowId)
    if (!flow) return
    const usage = this.limitOn(flow)
    if (usage) {
      this.markLimited(flowId, usage)
      if (trigger.source === "cron") return this.holdTick(flowId, trigger.id, payload)

      // Handed back, so its trigger offers it again after the reset.
      return trigger.offersAgain ? undefined : Promise.resolve(NOT_STARTED)
    }
    const busy = subject ? this.active.get(subject) : undefined
    const older = subject ? this.queued.get(flowId)?.find(q => q.subject === subject) : undefined
    const overlap = trigger.overlap ?? "skip"
    if (subject && overlap !== "skip" && (busy || older)) return this.keepNewest(flowId, trigger, overlap, payload, subject, busy, older)
    if (busy) {
      this.print(`${subject}: run ${busy.runId} (${busy.flowId}) is still going, so ${flowId} does not start`)
      return
    }
    if (subject && this.waiting(subject)) return

    const limit = flow.policy.maxRuns
    if (limit === undefined || (this.going.get(flowId) ?? 0) < limit) return this.begin(flowId, payload, subject)

    const line = this.queued.get(flowId) ?? []
    const done = new Promise<unknown>(settle => line.push({ flowId, payload, subject, settle }))
    this.queued.set(flowId, line)
    this.print(`${flowId}: ${limit} of ${limit} runs going, so ${subject ? `the run for ${subject}` : "a run"} waits (${line.length} waiting)`)

    return done
  }

  // Keeps one waiting event per ticket and Flow, the newest, to start once the ticket's run ends; cancelRunning also stops that run.
  private keepNewest(flowId: string, trigger: Trigger, overlap: Overlap, payload: unknown, subject: string, busy?: ActiveRun, older?: QueuedRun): Promise<unknown> {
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
      const line = this.queued.get(flowId) ?? []
      line.push({ flowId, payload, subject, after: subject, kept: true, settle })
      this.queued.set(flowId, line)
    }
    const instead = older ? ", in place of an older one" : ""

    if (!busy) this.print(`${subject}: ${flowId} runs from the newest event when it has room${instead}`)
    else if (overlap === "queueLatest") this.print(`${subject}: run ${busy.runId} (${busy.flowId}) is still going, so ${flowId} runs next from the newest event${instead}`)
    // A trigger's overlap governs its own Flow's runs only; another Flow's run on the ticket is left to finish.
    else if (busy.flowId !== flowId) this.print(`${subject}: run ${busy.runId} (${busy.flowId}) is another Flow's, so ${flowId} runs next from the newest event rather than stopping it${instead}`)
    else if (this.replacing.has(busy.runId)) this.print(`${subject}: run ${busy.runId} (${busy.flowId}) is stopping, so ${flowId} starts from the newest event${instead}`)
    else {
      this.print(`${subject}: stopping run ${busy.runId} (${busy.flowId}) so ${flowId} starts from the new event`)
      this.replacing.add(busy.runId)
      const reason = `replaced by a newer event (${flowId}/${trigger.id})`
      if (this.options.stop) void this.options.stop(busy.runId, reason).catch(err => this.print(`${subject}: could not stop run ${busy.runId}: ${(err as Error).message}`))
      else this.controllers.get(busy.runId)?.abort(reason)
    }

    return done
  }

  // Reads the switch; on finding a Flow on again, its queued Runs get their room before anything newer.
  private switchedOn(flowId: string): boolean {
    if (this.isOn(flowId)) {
      if (this.off.delete(flowId)) this.next(flowId)

      // Starting the held queue may have found it off again.
      return !this.off.has(flowId)
    }
    this.markOff(flowId)

    return false
  }

  // A switch that can't be read keeps its Flow off, said once per error, and is read again on the next poll.
  private isOn(flowId: string): boolean {
    try {
      const on = this.options.enabled?.(flowId) ?? true
      this.switchErrors.delete(flowId)

      return on
    } catch (err) {
      const text = (err as Error).message
      if (this.switchErrors.get(flowId) !== text) {
        this.switchErrors.set(flowId, text)
        this.note("warn", "switched-off", `${flowId}: could not read its switch (${text}), so it stays off`, { flowId, reason: `unread:${text}` })
      }

      return false
    }
  }

  // Says once that a Flow is off, whether a trigger or its queue found it so, and watches for it coming back on.
  private markOff(flowId: string) {
    if (this.off.has(flowId)) return
    this.off.add(flowId)
    this.recheck()
    this.note("info", "switched-off", `${flowId} is switched off, so its triggers start no Runs`, { flowId, reason: `off:${(this.options.now ?? (() => new Date()))().toISOString()}` })
  }

  private recheck() {
    this.offTimer ??= setInterval(() => this.checkOff(), this.options.switchPollMs ?? 5000)
    this.offTimer.unref?.()
  }

  // A limit that can't be read holds nothing back: a Run that meets it waits by itself.
  private limitOn(flow: Flow): LimitInForce | undefined {
    try {
      return this.options.limited?.(flow)
    } catch {
      return undefined
    }
  }

  // Says once that a Flow's triggers wait for a usage limit, and watches for its reset.
  private markLimited(flowId: string, { provider, until }: LimitInForce) {
    if (this.limited.has(flowId)) return
    this.limited.add(flowId)
    this.recheck()
    this.note("warn", "usage-limit", `${flowId}: the ${provider} usage limit is reached, so its triggers start no Runs until ${resetText(until)}`, { flowId, reason: `limit:${provider}:${new Date(until).toISOString()}` })
  }

  // A tick isn't offered again, so the latest one waits in the Flow's queue; the ones before it are let go, so the reset starts one Run, not a burst.
  private holdTick(flowId: string, tick: string, payload: unknown): Promise<unknown> {
    const line = this.queued.get(flowId) ?? []
    this.queued.set(flowId, line)
    const older = line.findIndex(q => q.tick === tick)
    if (older >= 0) line.splice(older, 1)[0]!.settle(undefined)

    return new Promise(settle => line.push({ flowId, payload, tick, settle }))
  }

  // A queue held while its Flow was off, or a usage limit was reached, starts once that is over, with no event needed; the timer ends when no Flow is held.
  private checkOff() {
    for (const flowId of [...this.off]) {
      if (this.stopping || !this.held.has(flowId)) this.off.delete(flowId)
      else this.switchedOn(flowId)
    }
    for (const flowId of [...this.limited]) {
      const flow = this.held.get(flowId)?.flow
      if (flow && !this.stopping && this.limitOn(flow)) continue
      this.limited.delete(flowId)
      if (flow && !this.stopping) this.next(flowId)
    }
    if ((this.off.size || this.limited.size) && !this.stopping) return
    clearInterval(this.offTimer)
    this.offTimer = undefined
  }

  // A switched-off Flow's queue holds no ticket from the Flows still on.
  private waiting(subject: string): boolean {
    return [...this.queued].some(([flowId, line]) => line.some(q => q.subject === subject) && this.isOn(flowId))
  }

  // Starts the Run now. A Run that can't start is reported once and counts as over, so its trigger doesn't offer it again.
  private begin(flowId: string, payload: unknown, subject?: string): Promise<unknown> {
    const flow = this.current(flowId)
    if (!flow) return Promise.resolve(NOT_STARTED)
    let started: { runId: string; done: Promise<unknown> }
    const controller = new AbortController()
    try {
      started = this.options.start(flow, payload, controller.signal)
    } catch (err) {
      this.note("error", "start-failed", `${flowId}: could not start a run: ${(err as Error).message}`, { flowId, ...(subject && { ticket: subject }) })

      return Promise.resolve()
    }
    this.going.set(flowId, (this.going.get(flowId) ?? 0) + 1)
    const done = started.done
      .catch(err => this.note("error", "run-failed", `${flowId}: run ${started.runId} failed: ${(err as Error).message}`, { flowId, runId: started.runId, ...(subject && { ticket: subject }) }))
      .finally(() => {
        if (subject && this.active.get(subject)?.runId === started.runId) this.active.delete(subject)
        this.unkeyed.delete(done)
        this.controllers.delete(started.runId)
        this.replacing.delete(started.runId)
        this.going.set(flowId, (this.going.get(flowId) ?? 1) - 1)
        if (!this.stopping) this.afterRunEnd(flow, started.runId)
        // Events kept for this ticket now wait only for room, which the Flow that freed it gives out first, oldest first.
        const freed = subject && !this.active.has(subject) ? [...this.queued.values()].flat().filter(q => q.after === subject) : []
        for (const q of freed) q.after = undefined
        for (const id of new Set([flowId, ...freed.map(q => q.flowId)])) this.next(id)
      })
    this.controllers.set(started.runId, controller)
    if (subject) this.active.set(subject, { runId: started.runId, flowId, done })
    else this.unkeyed.add(done)
    this.note("info", "started", `${flowId}: started run ${started.runId}${subject ? ` for ${subject}` : ""}`, { flowId, runId: started.runId, ...(subject && { ticket: subject }) })

    return done
  }

  // A hook that throws is noted, not let loose, so the Flow's queue still moves.
  private afterRunEnd(flow: Flow, runId: string) {
    try {
      this.options.afterRunEnd?.(flow, runId)
    } catch (err) {
      this.note("error", "run-failed", `${flow.id}: could not check run ${runId}'s end: ${(err as Error).message}`, { flowId: flow.id, runId })
    }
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
      const flow = this.current(flowId)
      const limit = flow?.policy.maxRuns
      if (limit !== undefined && (this.going.get(flowId) ?? 0) >= limit) return
      // A kept event whose ticket another run took first waits for that run too.
      if (q.kept && q.subject && this.active.has(q.subject)) {
        q.after = q.subject
        i++
        continue
      }
      // Read before each start, so a Flow switched off mid-drain keeps the rest queued until it is on again.
      if (!this.isOn(flowId)) return this.markOff(flowId)
      const usage = flow && this.limitOn(flow)
      if (usage) return this.markLimited(flowId, usage)
      line.splice(i, 1)
      if (q.subject && this.active.has(q.subject)) q.settle(NOT_STARTED)
      else void this.begin(flowId, q.payload, q.subject).then(q.settle)
    }
  }

  // The Flows held now, so fl0 watch can say how many it started on.
  watched(): string[] {
    return [...this.held.keys()]
  }

  running(): { subject: string; runId: string; flowId: string }[] {
    return [...this.active].map(([subject, r]) => ({ subject, runId: r.runId, flowId: r.flowId }))
  }

  // Stops watching first so nothing new starts, then asks the Runs to stop and waits for them.
  async stop(): Promise<void> {
    this.stopping = true
    clearInterval(this.offTimer)
    this.unsubscribe?.()
    for (const held of this.held.values()) for (const t of held.triggers.values()) t.stop()
    // What never got its turn is handed back, so a trigger with a memory offers it again on the next start.
    for (const line of this.queued.values()) for (const q of line.splice(0)) q.settle(NOT_STARTED)
    for (const controller of this.controllers.values()) controller.abort("fl0 watch stopped")
    await Promise.allSettled([...[...this.active.values()].map(r => r.done), ...this.unkeyed])
  }
}
