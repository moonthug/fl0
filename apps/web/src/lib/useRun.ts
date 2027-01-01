import { useEffect, useState } from "react"
import { socketUrl } from "./api.ts"
import type { RunEventView } from "./runLog.ts"
import { applyEvent, emptyOverlay, type RunOverlay } from "./runOverlay.ts"

const RECONNECT_MS = 1500

// replayed: the socket has sent the Run's past, so what changes now is the Run moving on.
type RunState = { overlay: RunOverlay; events: RunEventView[]; replayed: boolean }

const RETRIED = "fl0:run-retried"

// A retried Run's stream had closed when it finished, so the views following it open it again.
export const announceRetry = (runId: string) => window.dispatchEvent(new CustomEvent(RETRIED, { detail: runId }))

const fresh = (runId: string): RunState => ({ overlay: emptyOverlay(runId), events: [], replayed: false })

// One Run by id: its overlay folded Event by Event from its socket, and the Events themselves for the node log.
// Off, it opens no socket, so a child Run nobody is looking at isn't followed.
export function useRun(runId: string, on = true): RunState {
  const [state, setState] = useState(() => fresh(runId))

  useEffect(() => {
    setState(s => (s.overlay.runId === runId ? s : fresh(runId)))
    if (!on) return
    let ws: WebSocket | undefined
    let retry: ReturnType<typeof setTimeout> | undefined
    let frame: number | undefined
    let settle: number | undefined
    let stopped = false

    const open = () => {
      const socket = new WebSocket(socketUrl(runId))
      ws = socket
      // The socket replays the Run's Events first, so each connection folds from nothing and a reconnect counts nothing twice.
      let overlay = emptyOverlay(runId)
      const events: RunEventView[] = []
      let finished = false
      let replayed = false

      // One render a frame, however many Events the replay sends.
      const flush = () => {
        frame = undefined
        if (ws !== socket) return
        setState({ overlay, events: events.slice(), replayed })
        // The server sends the past in one go, so a frame with nothing new means it is all in.
        if (!replayed) settle = requestAnimationFrame(() => {
          settle = undefined
          replayed = true
          flush()
        })
      }

      socket.onmessage = m => {
        if (stopped || ws !== socket) return
        if (settle !== undefined) cancelAnimationFrame(settle)
        settle = undefined
        const event = JSON.parse(m.data as string) as RunEventView
        // A run.finished from before a retry ended the Run only until run.retried reopened it.
        if (event.kind === "run.finished") finished = true
        if (event.kind === "run.retried") finished = false
        overlay = applyEvent(overlay, event)
        events.push(event)
        frame ??= requestAnimationFrame(flush)
      }
      // Dropped before the Run finished (a restart, the network): what is shown stays until the new socket's replay takes its place.
      socket.onclose = () => {
        if (stopped || ws !== socket) return
        // A closed socket has sent all it will.
        if (!replayed) {
          replayed = true
          if (settle !== undefined) cancelAnimationFrame(settle)
          settle = undefined
          // A socket that sent nothing leaves what is shown as it is.
          if (events.length) frame ??= requestAnimationFrame(flush)
        }
        if (!finished) retry = setTimeout(open, RECONNECT_MS)
      }
    }

    open()
    const onRetried = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== runId || stopped) return
      clearTimeout(retry)
      // The old socket's pending flush would swallow the new one's first render.
      if (frame !== undefined) cancelAnimationFrame(frame)
      if (settle !== undefined) cancelAnimationFrame(settle)
      frame = settle = undefined
      const old = ws
      open()
      old?.close()
    }
    window.addEventListener(RETRIED, onRetried)

    return () => {
      window.removeEventListener(RETRIED, onRetried)
      stopped = true
      clearTimeout(retry)
      if (frame !== undefined) cancelAnimationFrame(frame)
      if (settle !== undefined) cancelAnimationFrame(settle)
      ws?.close()
    }
  }, [runId, on])

  // The render before the effect swaps Runs must not show the last Run's Events as this one's.
  return state.overlay.runId === runId ? state : fresh(runId)
}
