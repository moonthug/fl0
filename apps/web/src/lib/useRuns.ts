import { useSyncExternalStore } from "react"
import { api } from "./api.ts"
import { mergeRuns } from "./runList.ts"
import type { RunSummary } from "./runLog.ts"

const POLL_MS = 3000
// Runs still going are wanted wherever they sit in the history, for the nav's count and the human questions.
const ACTIVE = ["running", "waiting"]
const ACTIVE_MAX = 200

// The Runs the list is narrowed to, such as one Flow's, read past what the main list holds.
export type FlowRunsQuery = { flow?: string; status?: readonly string[]; q?: string; days?: string }
const FLOW_PAGE = 200

export const flowRunsKey = ({ flow, status = [], q, days }: FlowRunsQuery) => [flow, ...status.map(s => `status:${s}`), days && `days:${days}`, q && `q:${q}`].filter(Boolean).join(" ")

// flowPages holds, for each such list read, whether the server has more of it.
type State = { runs: RunSummary[]; loading: boolean; error?: string; more: boolean; loadingMore: boolean; flowPages: Record<string, boolean> }

const LOADING: State = { runs: [], loading: true, more: false, loadingMore: false, flowPages: {} }

// One poll for the whole page, however many components want the Runs, started by the first and stopped by the last.
// It reads the newest page once, then each poll asks only for the Runs with events since the last answer.
class RunsFeed {
  private state = LOADING
  private listeners = new Set<() => void>()
  private timer?: ReturnType<typeof setInterval>
  // Bumped on each start and stop, so an answer to an earlier read is dropped.
  private generation = 0
  private since?: string
  private next?: string
  private flowNext = new Map<string, string | undefined>()
  private flowReads = new Set<string>()
  // Bumped when the list is read afresh, so a later page of a list since dropped isn't taken for its first.
  private epoch = 0

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    if (this.listeners.size === 1) this.start()

    return () => {
      this.listeners.delete(listener)
      if (!this.listeners.size) this.stop()
    }
  }

  snapshot = () => this.state

  read = () => this.guard(async generation => {
    if (this.since === undefined) return this.first(generation)

    const changed = await api.runsSince(this.since)
    if (generation !== this.generation) return
    if (changed.reset) return this.first(generation)
    this.since = changed.since
    this.update(mergeRuns(this.state.runs, changed.items))
  })

  // The page after the oldest one read; Runs it repeats are merged, not doubled.
  loadMore = () => {
    if (!this.next || this.state.loadingMore) return
    const cursor = this.next
    this.set({ ...this.state, loadingMore: true })

    return this.guard(async generation => {
      const page = await api.runs({ cursor })
      if (generation !== this.generation) return
      this.next = page.next
      this.update(mergeRuns(this.state.runs, page.items), { loadingMore: false })
    }, () => this.set({ ...this.state, loadingMore: false }))
  }

  // The next page of the Runs a query narrows to, newest first, merged into the list; polls then keep them current with the rest.
  loadFlow = (query: FlowRunsQuery) => {
    const key = flowRunsKey(query)
    const cursor = this.flowNext.get(key)
    const epoch = this.epoch
    const reading = `${epoch} ${key}`
    if (this.flowReads.has(reading) || (key in this.state.flowPages && !cursor)) return
    this.flowReads.add(reading)
    this.set({ ...this.state, loadingMore: true })

    return this.guard(async generation => {
      const page = await api.runs({ ...query, limit: FLOW_PAGE, ...(cursor && { cursor }) })
      if (generation !== this.generation) return
      if (cursor && epoch !== this.epoch) return
      this.flowNext.set(key, page.next)
      // Polls keep the Runs already held current, so an answer slower than a poll must not put an old one back.
      const held = new Set(this.state.runs.map(r => r.id))
      this.update(mergeRuns(this.state.runs, page.items.filter(r => !held.has(r.id))), { loadingMore: false, flowPages: { ...this.state.flowPages, [key]: Boolean(page.next) } })
    }, () => this.set({ ...this.state, loadingMore: false })).finally(() => this.flowReads.delete(reading))
  }

  // A Run named in the URL that no page read yet, such as an old one linked to; a shortened id, as old Logs links had, reads up to two, so one that starts more than one Run can be told apart.
  // Answers whether the server was read, so a Run is only ever called missing on its word.
  include = (runId: string): Promise<boolean> => {
    if (this.state.runs.some(r => r.id === runId)) return Promise.resolve(true)
    let read = false

    return this.guard(async generation => {
      const page = await api.runs({ run: runId, limit: 2 })
      read = true
      if (generation !== this.generation) return
      this.update(mergeRuns(this.state.runs, page.items.filter(r => r.id.startsWith(runId))))
    }).then(() => read)
  }

  private async first(generation: number) {
    const [page, active] = await Promise.all([api.runs(), api.runs({ status: ACTIVE, limit: ACTIVE_MAX })])
    if (generation !== this.generation) return
    // The first answer's token is the older, so nothing that changed between the two reads is missed.
    this.since = page.since
    this.next = page.next
    // Afresh after a reset too, as a Run held from before could have ended unseen.
    this.flowNext.clear()
    this.epoch++
    this.update(mergeRuns([], [...page.items, ...active.items]), { flowPages: {} })
  }

  // Runs work for this generation; the last good list stays up while the server can't be read.
  private guard(work: (generation: number) => Promise<void>, failed?: () => void): Promise<void> {
    const generation = this.generation

    return work(generation).catch(err => {
      if (generation !== this.generation) return
      failed?.()
      const s = this.state
      const error = err instanceof Error ? err.message : String(err)
      this.set(s.error === error && !s.loading ? s : { ...s, loading: false, error })
    })
  }

  private update(runs: RunSummary[], change: Partial<State> = {}) {
    const s = this.state
    const more = Boolean(this.next)
    const same = runs === s.runs && !s.loading && !s.error && s.more === more && Object.entries(change).every(([k, v]) => s[k as keyof State] === v)
    this.set(same ? s : { ...s, ...change, runs, loading: false, error: undefined, more })
  }

  private start() {
    this.generation++
    void this.read()
    this.timer = setInterval(() => void this.read(), POLL_MS)
  }

  private stop() {
    this.generation++
    clearInterval(this.timer)
    this.state = LOADING
    this.since = undefined
    this.next = undefined
    this.flowNext.clear()
  }

  private set(next: State) {
    if (next === this.state) return
    this.state = next
    this.listeners.forEach(listener => listener())
  }
}

const feed = new RunsFeed()
const refresh = () => void feed.read()
const loadMore = () => void feed.loadMore()
const loadFlow = (query: FlowRunsQuery) => void feed.loadFlow(query)
const include = (runId: string) => feed.include(runId)

export type RunsFeedView = State & { refresh(): void; loadMore(): void; loadFlow(query: FlowRunsQuery): void; include(runId: string): Promise<boolean> }

// The newest Runs and every one still going, polled so a new one or a change of status shows without a reload. error is set while the server can't be read.
// refresh polls now, for a change the page knows of before the next poll; loadMore reads the next older page; loadFlow the next of one Flow's; include reads one Run the pages haven't reached.
export function useRuns(): RunsFeedView {
  const state = useSyncExternalStore(feed.subscribe, feed.snapshot)

  return { ...state, refresh, loadMore, loadFlow, include }
}
