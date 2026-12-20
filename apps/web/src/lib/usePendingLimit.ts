import { useEffect, useRef, useState } from "react"

// The process driving the Run may drop a queued change without writing an event, so waiting stops after this.
export const PENDING_TIMEOUT_MS = 60_000
export const NOT_APPLIED = "Not applied: the process driving the Run didn't take this change"

type Pending<T> = { values: T; from: string }

// A limit change queued for another process: pending until the limits show it, or move elsewhere, or time runs out.
export function usePendingLimit<T>(now: string, applied: (values: T) => boolean) {
  const [pending, setPending] = useState<Pending<T>>()
  const [notApplied, setNotApplied] = useState(false)
  // The limits when the queue answer arrives, which may be newer than when the change was sent.
  const latest = useRef(now)
  latest.current = now

  useEffect(() => {
    if (!pending) return
    if (applied(pending.values)) return setPending(undefined)
    if (now !== pending.from) {
      setPending(undefined)
      setNotApplied(true)
    }
  }, [now, pending])

  useEffect(() => {
    if (!pending) return
    const timer = setTimeout(() => {
      setPending(undefined)
      setNotApplied(true)
    }, PENDING_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [pending])

  return {
    pending: pending?.values,
    notApplied,
    queue(values: T) {
      setNotApplied(false)
      setPending({ values, from: latest.current })
    },
    dismiss: () => setNotApplied(false),
  }
}
