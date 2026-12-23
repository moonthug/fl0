import { useCallback, useEffect, useRef, useState } from "react"
import { fetchLogs, logsSocketUrl, mergeEntries, type LiveLogs, type LogEntry } from "./logs.ts"
import type { LogsFilter } from "./route.ts"

// How long the page waits before reconnecting a stream that dropped.
const RECONNECT_MS = 2000

// The log lines a filter picks, newest first; while live, new lines come over /ws/logs, and on resuming or reconnecting what was missed is fetched first.
export function useLogs(filter: LogsFilter, live: boolean) {
  const key = JSON.stringify({ ...filter, node: undefined })
  // The filters the entries were read for: lines for others are replaced, lines for these merged, so a snapshot never drops what the socket sent first.
  const [held, setHeld] = useState<{ key: string; entries: LogEntry[] }>({ key, entries: [] })
  const [next, setNext] = useState<string>()
  const [error, setError] = useState<string>()
  const add = useCallback((items: LogEntry[], older = false) => setHeld(old => {
    if (old.key !== key) return { key, entries: items }

    return { key, entries: older ? mergeEntries(old.entries, items) : mergeEntries(items, old.entries) }
  }), [key])

  // The filters now shown, so an answer to filters since changed is dropped rather than shown.
  const current = useRef(key)
  current.current = key

  const refresh = useCallback(async (keep: boolean) => {
    try {
      const page = await fetchLogs(filter)
      if (current.current !== key) return
      add(page.items)
      if (!keep) setNext(page.next)
      setError(undefined)
    } catch (err) {
      if (current.current === key) setError((err as Error).message)
    }
    // key stands for filter without the Node it picks, which doesn't change what is fetched.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, add])

  useEffect(() => void refresh(false), [refresh])

  const paused = useRef(false)
  const [dropped, setDropped] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!live) {
      setDropped(false)
      return void (paused.current = true)
    }
    if (paused.current) void refresh(true)
    paused.current = false
    const socket = new WebSocket(logsSocketUrl(filter))
    let retry: ReturnType<typeof setTimeout> | undefined
    let done = false
    // Shown as live again only once the stream is open.
    socket.onopen = () => setDropped(false)
    socket.onmessage = m => add((JSON.parse(String(m.data)) as LiveLogs).entries)
    socket.onclose = () => {
      if (done) return
      setDropped(true)
      retry = setTimeout(() => {
        paused.current = true
        setAttempt(n => n + 1)
      }, RECONNECT_MS)
    }

    return () => {
      done = true
      clearTimeout(retry)
      socket.close()
    }
    // key stands for filter without the Node it picks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, key, attempt])

  async function older() {
    if (next === undefined) return
    const asked = key
    const page = await fetchLogs(filter, next)
    if (current.current !== asked) return
    add(page.items, true)
    setNext(page.next)
  }

  // Lines for the filters before stay shown until the new ones arrive.
  return { entries: held.entries, next, error, dropped, older, refresh: () => refresh(true) }
}
