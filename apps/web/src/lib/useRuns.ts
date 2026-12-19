import { useCallback, useEffect, useRef, useState } from "react"
import { api } from "./api.ts"
import { mergeRuns } from "./runList.ts"
import type { RunSummary } from "./runLog.ts"

const POLL_MS = 3000

type State = { runs: RunSummary[]; loading: boolean; error?: string }

// Every Run, polled so a new one or a change of status shows without a reload. error is set while the server can't be read.
// refresh reads the list now, for a change the page knows of before the next poll.
export function useRuns(): { runs: RunSummary[]; loading: boolean; error?: string; refresh(): void } {
  const [state, setState] = useState<State>({ runs: [], loading: true })
  const read = useRef(() => {})

  useEffect(() => {
    let stopped = false

    const poll = () =>
      api.runs()
        .then(next => {
          if (stopped) return
          setState(s => {
            const runs = mergeRuns(s.runs, next)

            return runs === s.runs && !s.loading && !s.error ? s : { runs, loading: false }
          })
        })
        // The last good list stays up while the server can't be read.
        .catch(err => {
          if (stopped) return
          const error = err instanceof Error ? err.message : String(err)
          setState(s => (s.error === error && !s.loading ? s : { runs: s.runs, loading: false, error }))
        })

    read.current = () => void poll()
    void poll()
    const timer = setInterval(poll, POLL_MS)

    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [])

  const refresh = useCallback(() => read.current(), [])

  return { ...state, refresh }
}
