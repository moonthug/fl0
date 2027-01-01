import { useMemo, useSyncExternalStore } from "react"
import type { Flow } from "@fl0/graph"
import { api, socketUrl } from "./api.ts"
import { childSteps, currentStep, latestChildren, type Step } from "./childRuns.ts"
import type { RunEventView } from "./runLog.ts"
import { applyEvent, emptyOverlay, type RunOverlay } from "./runOverlay.ts"

export type ChildRunView = { events: RunEventView[]; status: string; steps: Step[]; flow?: Flow; replayed: boolean }

type Shown = { events: RunEventView[]; status: string; flow?: Flow; replayed: boolean }

// One child Run, shared by everything on screen that shows it, so a Note, a panel and a card following the same child open one socket.
type Entry = {
  users: number
  shown: Shown
  listeners: Set<() => void>
  socket?: WebSocket
  read?: boolean
  flowReading?: boolean
  stop(): void
}

const RECONNECT_MS = 1500
const EMPTY: Shown = { events: [], status: "running", replayed: false }
const entries = new Map<string, Entry>()

function entryOf(runId: string): Entry {
  let entry = entries.get(runId)
  if (entry) return entry
  const created: Entry = {
    users: 0, shown: EMPTY, listeners: new Set(),
    stop() {
      created.socket?.close()
      created.socket = undefined
    },
  }
  entry = created
  entries.set(runId, entry)

  return entry
}

const notify = (entry: Entry, shown: Shown) => {
  entry.shown = shown
  entry.listeners.forEach(l => l())
}

// The child's Flow, to tell its trigger and End from the steps; a failed read is tried again on the child's next Event.
function readFlow(runId: string, entry: Entry) {
  if (entry.shown.flow || entry.flowReading) return
  entry.flowReading = true
  Promise.resolve().then(() => api.runFlow(runId)).then(
    r => { entry.flowReading = false; if (entries.get(runId) === entry) notify(entry, { ...entry.shown, flow: r.flow }) },
    () => { entry.flowReading = false },
  )
}

// A running child over its socket, which replays its Events then streams new ones, folded a frame at a time.
function follow(runId: string, entry: Entry) {
  if (entry.socket) return
  let overlay: RunOverlay = emptyOverlay(runId)
  let events: RunEventView[] = []
  let finished = false
  let frame: number | undefined
  const open = () => {
    const socket = new WebSocket(socketUrl(runId))
    entry.socket = socket
    // Each connection replays from the start, so it folds from nothing.
    overlay = emptyOverlay(runId)
    events = []
    socket.onmessage = m => {
      if (entry.socket !== socket) return
      const event = JSON.parse(m.data as string) as RunEventView
      if (event.kind === "run.finished") finished = true
      if (event.kind === "run.retried") finished = false
      overlay = applyEvent(overlay, event)
      events.push(event)
      frame ??= requestAnimationFrame(() => {
        frame = undefined
        notify(entry, { ...entry.shown, events: events.slice(), status: overlay.status, replayed: true })
        readFlow(runId, entry)
      })
    }
    socket.onclose = () => {
      if (entry.socket !== socket) return
      entry.socket = undefined
      if (!finished && entry.users > 0) setTimeout(() => { if (entry.users > 0 && !entry.socket) open() }, RECONNECT_MS)
    }
  }
  open()
  const stop = entry.stop
  entry.stop = () => {
    if (frame !== undefined) cancelAnimationFrame(frame)
    stop()
  }
}

// A finished child read once over HTTP, masked by the server as its socket is; no socket is opened for it.
function readOnce(runId: string, entry: Entry) {
  if (entry.read) return
  entry.read = true
  api.run(runId).then(
    run => { if (entries.get(runId) === entry) notify(entry, { ...entry.shown, events: run.events, status: run.status, replayed: true }) },
    () => { entry.read = false },
  )
}

function subscribe(runId: string, ended: boolean, listener: () => void): () => void {
  const entry = entryOf(runId)
  entry.users++
  entry.listeners.add(listener)
  if (ended && !entry.socket) readOnce(runId, entry)
  else follow(runId, entry)
  readFlow(runId, entry)

  return () => {
    entry.listeners.delete(listener)
    if (--entry.users > 0) return
    entry.stop()
    entries.delete(runId)
  }
}

const NOTHING = () => () => {}

// One child Run while on: a running one over a socket shared with everything else showing it, a finished one (ended) read once.
// Steps wait for the child's Flow, so its trigger and End never show as steps.
export function useChildRun(runId: string | undefined, on: boolean, ended = false): ChildRunView {
  const key = on && runId !== undefined ? runId : undefined
  const shown = useSyncExternalStore(
    useMemo(() => (key === undefined ? NOTHING : (l: () => void) => subscribe(key, ended, l)), [key, ended]),
    () => (key === undefined ? EMPTY : entries.get(key)?.shown ?? EMPTY),
  )
  const steps = useMemo(() => (shown.flow ? childSteps(shown.events, shown.flow) : []), [shown.events, shown.flow])

  return { ...shown, steps }
}

// The child Run of a running Subflow step, for following a Subflow inside a Subflow.
export function innerChild(view: ChildRunView): string | undefined {
  const step = currentStep(view.steps)
  if (step?.type !== "subflow" || step.state !== "running") return undefined
  // Only the current attempt's children: a loop back to the step starts a new child.
  return latestChildren(view.events, step.nodeId).find(c => c.status === "running")?.runId
}
