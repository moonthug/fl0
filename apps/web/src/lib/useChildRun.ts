import { useEffect, useMemo, useRef, useSyncExternalStore } from "react"
import type { Flow } from "@fl0/graph"
import { api, socketUrl } from "./api.ts"
import { childrenOf, childSteps, currentStep, withInner, type Step } from "./childRuns.ts"
import type { RunEventView } from "./runLog.ts"
import { applyEvent, emptyOverlay, type RunOverlay } from "./runOverlay.ts"

export type ChildRunView = { events: RunEventView[]; status: string; steps: Step[]; flow?: Flow; replayed: boolean }

type Shown = ChildRunView
type Heard = Omit<Shown, "steps">

// One child Run, shared by everything on screen that shows it, so a Note, a panel and a card following the same child open one socket.
type Entry = {
  users: number
  shown: Shown
  // Its steps as its own Events tell them, before what goes on inside its Subflows.
  steps: Step[]
  // The child Runs going on inside it, each followed too, and how to stop following it.
  inside: Map<string, () => void>
  listeners: Set<() => void>
  socket?: WebSocket
  read?: boolean
  flowReading?: boolean
  settling?: boolean
  // Whether what shows the child knows it has ended, as its parent says; asked before reconnecting.
  ended: () => boolean
  stop(): void
}

const RECONNECT_MS = 1500
const RETRY_MS = 3000
const EMPTY: Shown = { events: [], status: "running", steps: [], replayed: false }
const entries = new Map<string, Entry>()

function entryOf(runId: string): Entry {
  let entry = entries.get(runId)
  if (entry) return entry
  const created: Entry = {
    users: 0, shown: EMPTY, steps: [], inside: new Map(), listeners: new Set(), ended: () => false,
    stop() {
      created.inside.forEach(leave => leave())
      created.inside.clear()
      created.socket?.close()
      created.socket = undefined
    },
  }
  entry = created
  entries.set(runId, entry)

  return entry
}

// Steps wait for the child's Flow, so its trigger and End never show as steps.
function notify(entry: Entry, heard: Heard) {
  entry.steps = heard.flow ? childSteps(heard.events, heard.flow) : []
  entry.shown = { ...heard, steps: entry.steps }
  followInside(entry)
  publish(entry)
}

const goingOnIn = (entry: Entry, step: Step) =>
  step.type === "subflow" && step.state === "running" ? childrenOf(entry.shown.events, step.nodeId).filter(c => c.status === "running").map(c => c.runId) : []

// Follows each child Run going on inside this one, as which of them has the newest line is known only by hearing them all.
function followInside(entry: Entry) {
  const going = new Set(entry.steps.flatMap(s => goingOnIn(entry, s)))
  for (const [runId, leave] of entry.inside) {
    if (going.has(runId)) continue
    entry.inside.delete(runId)
    leave()
  }
  for (const runId of going) if (!entry.inside.has(runId)) entry.inside.set(runId, subscribe(runId, () => false, () => publish(entry)))
}

function publish(entry: Entry) {
  const steps = entry.steps.map(s => withInner(s, goingOnIn(entry, s).map(runId => ({ runId, steps: entries.get(runId)?.shown.steps ?? [] }))))
  entry.shown = { ...entry.shown, steps }
  entry.listeners.forEach(l => l())
}

// The child's Flow, to tell its trigger and End from the steps; a failed read is tried again while the child is shown, Events or not.
function readFlow(runId: string, entry: Entry) {
  if (entry.shown.flow || entry.flowReading) return
  entry.flowReading = true
  Promise.resolve().then(() => api.runFlow(runId)).then(
    r => { entry.flowReading = false; if (entries.get(runId) === entry) notify(entry, { ...entry.shown, flow: r.flow }) },
    () => {
      entry.flowReading = false
      setTimeout(() => { if (entry.users > 0 && entries.get(runId) === entry) readFlow(runId, entry) }, RETRY_MS)
    },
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
      if (finished || entry.users === 0) return
      setTimeout(() => {
        if (entry.users === 0 || entry.socket || entries.get(runId) !== entry) return
        // A child that ended while its socket was down is read once over HTTP, not reconnected to.
        if (entry.ended()) readOnce(runId, entry)
        else open()
      }, RECONNECT_MS)
    }
  }
  open()
  const stop = entry.stop
  entry.stop = () => {
    if (frame !== undefined) cancelAnimationFrame(frame)
    stop()
  }
}

// A finished child read once over HTTP, masked by the server as its socket is, and read again while shown if that fails; no socket is opened for it.
function readOnce(runId: string, entry: Entry) {
  if (entry.read) return
  entry.read = true
  api.run(runId).then(
    run => { if (entries.get(runId) === entry) notify(entry, { ...entry.shown, events: run.events, status: run.status, replayed: true }) },
    () => {
      entry.read = false
      setTimeout(() => { if (entry.users > 0 && entries.get(runId) === entry) readOnce(runId, entry) }, RETRY_MS)
    },
  )
}

const heardEnd = (entry: Entry) => entry.shown.events.some(e => e.kind === "run.finished")

function subscribe(runId: string, ended: () => boolean, listener: () => void): () => void {
  const entry = entryOf(runId)
  entry.users++
  entry.listeners.add(listener)
  entry.ended = ended
  // A child heard to finish over its socket already holds every Event, so it is not read again.
  if (ended() && !entry.socket) { if (!heardEnd(entry)) readOnce(runId, entry) }
  else follow(runId, entry)
  readFlow(runId, entry)

  return () => {
    entry.listeners.delete(listener)
    if (--entry.users > 0) return
    // After the commit, so a re-subscribe in the same commit finds the entry as it was.
    queueMicrotask(() => {
      if (entry.users > 0 || entries.get(runId) !== entry) return
      entry.stop()
      entries.delete(runId)
    })
  }
}

// A child the parent says ended while its socket is open gets a moment for the end to arrive; if it doesn't, the socket closes and the child is read over HTTP.
function settle(runId: string) {
  const entry = entries.get(runId)
  if (!entry?.socket || entry.settling || heardEnd(entry)) return
  entry.settling = true
  setTimeout(() => {
    entry.settling = false
    if (entry.users === 0 || entries.get(runId) !== entry || heardEnd(entry)) return
    const socket = entry.socket
    // Cleared first, so its close doesn't reconnect.
    entry.socket = undefined
    socket?.close()
    readOnce(runId, entry)
  }, RECONNECT_MS)
}

const NOTHING = () => () => {}

// One child Run while on: a running one over a socket shared with everything else showing it, a finished one (ended) read once.
export function useChildRun(runId: string | undefined, on: boolean, ended = false): ChildRunView {
  const key = on && runId !== undefined ? runId : undefined
  const endedNow = useRef(ended)
  endedNow.current = ended
  const shown = useSyncExternalStore(
    useMemo(() => (key === undefined ? NOTHING : (l: () => void) => subscribe(key, () => endedNow.current, l)), [key]),
    () => (key === undefined ? EMPTY : entries.get(key)?.shown ?? EMPTY),
  )
  useEffect(() => { if (key !== undefined && ended) settle(key) }, [key, ended])

  return shown
}

// The child Run of a running Subflow step, for following a Subflow inside a Subflow.
export const innerChild = (view: ChildRunView): string | undefined => currentStep(view.steps)?.inner
