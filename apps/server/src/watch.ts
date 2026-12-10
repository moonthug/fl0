import type { Adapter } from "@fl0/adapters"
import type { Flow } from "@fl0/graph"

// Starts one Run and settles when it ends; the signal asks it to stop.
export type StartRun = (flow: Flow, trigger: unknown, signal: AbortSignal) => { runId: string; done: Promise<unknown> }

export interface WatchOptions {
  flows: Flow[]
  adapters: Record<string, Adapter>
  start: StartRun
  print?: (line: string) => void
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
  private readonly controller = new AbortController()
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

    return watches.length
  }

  private fire(flow: Flow, payload: unknown) {
    if (this.controller.signal.aborted) return
    const subject = subjectOf(payload)
    const busy = subject ? this.active.get(subject) : undefined
    if (busy) {
      this.print(`${subject}: run ${busy.runId} (${busy.flowId}) is still going, so ${flow.id} does not start`)
      return
    }

    let started: { runId: string; done: Promise<unknown> }
    try {
      started = this.options.start(flow, payload, this.controller.signal)
    } catch (err) {
      this.print(`${flow.id}: could not start a run: ${(err as Error).message}`)
      return
    }
    const done = started.done
      .catch(err => this.print(`${flow.id}: run ${started.runId} failed: ${(err as Error).message}`))
      .finally(() => {
        if (subject && this.active.get(subject)?.runId === started.runId) this.active.delete(subject)
        this.unkeyed.delete(done)
      })
    if (subject) this.active.set(subject, { runId: started.runId, flowId: flow.id, done })
    else this.unkeyed.add(done)
    this.print(`${flow.id}: started run ${started.runId}${subject ? ` for ${subject}` : ""}`)
  }

  running(): { subject: string; runId: string; flowId: string }[] {
    return [...this.active].map(([subject, r]) => ({ subject, runId: r.runId, flowId: r.flowId }))
  }

  // Stops watching first so nothing new starts, then asks the Runs to stop and waits for them.
  async stop(): Promise<void> {
    for (const stop of this.stops.splice(0)) stop()
    this.controller.abort()
    await Promise.allSettled([...[...this.active.values()].map(r => r.done), ...this.unkeyed])
  }
}
