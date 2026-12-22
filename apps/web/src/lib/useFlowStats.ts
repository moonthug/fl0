import { useCallback, useEffect, useRef, useState } from "react"
import { api, type FlowStats } from "./api.ts"
import type { Period } from "./route.ts"
import { useRuns } from "./useRuns.ts"

export type FlowStatsView = {
  // Undefined until the first answer; the last good figures stay up while others are read.
  stats?: FlowStats[]
  error?: string
  // Shows the switch moved at once, and moves it back if the server refuses.
  setEnabled(id: string, enabled: boolean): void
}

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err))

// Every Flow's figures over a period, read again when the page's one feed of Runs shows a Run started or ended.
export function useFlowStats(days: Period): FlowStatsView {
  const { runs, loading } = useRuns()
  const [stats, setStats] = useState<FlowStats[]>()
  const [readError, setReadError] = useState<string>()
  const [switchError, setSwitchError] = useState<string>()
  // Switches moved but not yet answered, laid over whatever figures arrive meanwhile.
  const [moving, setMoving] = useState<Record<string, boolean>>({})
  // Counts reads, so an answer overtaken by a later one is dropped.
  const asked = useRef(0)

  const read = useCallback(() => {
    const request = ++asked.current
    api.flowStats(days).then(
      list => {
        if (request !== asked.current) return
        setStats(list)
        setReadError(undefined)
      },
      err => { if (request === asked.current) setReadError(messageOf(err)) },
    )
  }, [days])

  useEffect(() => {
    read()

    return () => { asked.current++ }
  }, [read])

  const going = loading ? undefined : runs.map(r => `${r.id} ${r.status}`).join()
  const seen = useRef<string>(undefined)
  useEffect(() => {
    if (going === undefined) return
    // The feed's first list says nothing new: the figures are being read already.
    if (seen.current !== undefined && seen.current !== going) read()
    seen.current = going
  }, [going, read])

  const setEnabled = useCallback(async (id: string, enabled: boolean) => {
    setSwitchError(undefined)
    setMoving(m => ({ ...m, [id]: enabled }))
    const result = await api.setEnabled(id, enabled).catch(err => ({ ok: false as const, error: messageOf(err) }))
    if (result.ok) {
      setStats(list => list?.map(f => (f.id === id ? { ...f, enabled: result.enabled } : f)))
      // An answer already on its way may be from before the switch, so it is asked for again.
      read()
    } else setSwitchError(result.error)
    setMoving(({ [id]: _, ...rest }) => rest)
  }, [read])

  return {
    stats: stats?.map(f => (f.id in moving ? { ...f, enabled: moving[f.id]! } : f)),
    error: switchError ?? readError,
    setEnabled: (id, enabled) => void setEnabled(id, enabled),
  }
}
