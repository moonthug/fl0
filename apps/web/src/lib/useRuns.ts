import { useSyncExternalStore } from "react"
import { api } from "./api.ts"
import { mergeRuns } from "./runList.ts"
import type { RunSummary } from "./runLog.ts"

const POLL_MS = 3000

type State = { runs: RunSummary[]; loading: boolean; error?: string }

const LOADING: State = { runs: [], loading: true }

// One poll for the whole page, however many components want the Runs, started by the first and stopped by the last.
class RunsFeed {
  private state = LOADING
  private listeners = new Set<() => void>()
  private timer?: ReturnType<typeof setInterval>
  // Bumped on each start and stop, so an answer to an earlier poll is dropped.
  private generation = 0

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    if (this.listeners.size === 1) this.start()

    return () => {
      this.listeners.delete(listener)
      if (!this.listeners.size) this.stop()
    }
  }

  snapshot = () => this.state

  read = () => {
    const generation = this.generation

    return api.runs()
      .then(next => {
        if (generation !== this.generation) return
        const s = this.state
        const runs = mergeRuns(s.runs, next)
        this.set(runs === s.runs && !s.loading && !s.error ? s : { runs, loading: false })
      })
      // The last good list stays up while the server can't be read.
      .catch(err => {
        if (generation !== this.generation) return
        const s = this.state
        const error = err instanceof Error ? err.message : String(err)
        this.set(s.error === error && !s.loading ? s : { runs: s.runs, loading: false, error })
      })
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
  }

  private set(next: State) {
    if (next === this.state) return
    this.state = next
    this.listeners.forEach(listener => listener())
  }
}

const feed = new RunsFeed()
const refresh = () => void feed.read()

// Every Run, polled so a new one or a change of status shows without a reload. error is set while the server can't be read.
// refresh reads the list now, for a change the page knows of before the next poll.
export function useRuns(): { runs: RunSummary[]; loading: boolean; error?: string; refresh(): void } {
  const state = useSyncExternalStore(feed.subscribe, feed.snapshot)

  return { ...state, refresh }
}
