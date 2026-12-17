import { useEffect, useState } from "react"
import { api, socketUrl } from "./api.ts"
import { flowRuns, type RunEventView } from "./runLog.ts"
import { applyEvent, emptyOverlay, type RunOverlay } from "./runOverlay.ts"

const POLL_MS = 3000

// The newest Run of the Flow on the canvas, folded Event by Event from its socket; a newer Run takes over when one starts.
export function useRunOverlay(flowId: string | undefined): RunOverlay | undefined {
  const [overlay, setOverlay] = useState<RunOverlay>()

  useEffect(() => {
    setOverlay(undefined)
    if (!flowId) return
    let runId: string | undefined
    let ws: WebSocket | undefined
    let stopped = false

    const watch = (id: string) => {
      ws?.close()
      runId = id
      // The socket replays the Run's Events first, so the overlay starts afresh.
      setOverlay(emptyOverlay(id))
      const socket = new WebSocket(socketUrl(id))
      ws = socket
      let finished = false
      socket.onmessage = m => {
        if (ws !== socket) return
        const event = JSON.parse(m.data as string) as RunEventView
        if (event.kind === "run.finished") finished = true
        setOverlay(o => (o && o.runId === id ? applyEvent(o, event) : o))
      }
      // Dropped before the Run finished (a restart, the network): forget it, so the next poll watches it again and its replay rebuilds the overlay.
      socket.onclose = () => {
        if (ws === socket && !finished) runId = undefined
      }
    }
    const poll = () =>
      api.runs()
        .then(runs => {
          const newest = flowRuns(runs, flowId)[0]
          if (!stopped && newest && newest.id !== runId) watch(newest.id)
        })
        // A server without an engine has no Runs to show.
        .catch(() => {})

    void poll()
    const timer = setInterval(poll, POLL_MS)

    return () => {
      stopped = true
      clearInterval(timer)
      ws?.close()
    }
  }, [flowId])

  return overlay
}
