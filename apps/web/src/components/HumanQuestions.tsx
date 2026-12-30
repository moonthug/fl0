import { useCallback, useEffect, useRef, useState } from "react"
import type { HumanAnswer } from "@fl0/graph"
import { api, socketUrl, type RunFlow } from "../lib/api.ts"
import { ledTo, pendingQuestions, splitSubject, type Question, type RunEventLite } from "../lib/questions.ts"
import type { RunSummary } from "../lib/runLog.ts"
import { useRuns } from "../lib/useRuns.ts"
import { MoreChip, QuestionChip, type QuestionContext } from "./QuestionChip.tsx"
import { QuestionWindow } from "./QuestionWindow.tsx"

// Posts an answer; a server that can't be reached is a refusal like any other.
export const sendAnswer = (q: Question, answer: HumanAnswer) => api.answer(q.runId, q.nodeId, answer, q.wait).catch((err: Error) => ({ ok: false as const, error: err.message }))

const keyOf = (q: Question) => `${q.runId}/${q.nodeId}`

// Chips shown before the rest fold into "+N more".
const CHIPS = 4
const TICK_MS = 30_000

type Mode = "open" | "max"
type Flow = { name: string; labels: Record<string, string> }

// A Flow version's name and Node labels, read once per version for every question asked in it.
const flowReads = new Map<string, Promise<RunFlow>>()
const versionOf = (run: RunSummary) => `${run.flowId}@${run.flowVersion}`

// Drops the keys of questions no longer waiting, so one answered elsewhere or timed out loses its chip or window.
const pruned = <T,>(state: Record<string, T>, live: Set<string>): Record<string, T> => {
  const kept = Object.entries(state).filter(([k]) => live.has(k))

  return kept.length === Object.keys(state).length ? state : Object.fromEntries(kept)
}

const without = <T,>(state: Record<string, T>, key: string): Record<string, T> => {
  if (!(key in state)) return state
  const { [key]: _, ...rest } = state

  return rest
}

// Human Nodes' questions from every unfinished Run, as a dock at the bottom right: each a chip, an open window or maximised.
export function HumanQuestions() {
  const [events, setEvents] = useState<Record<string, RunEventLite[]>>({})
  const [mode, setMode] = useState<Record<string, Mode>>({})
  const [text, setText] = useState<Record<string, string>>({})
  // A form's values by question, so what's picked carries between chip, window and maximised.
  const [values, setValues] = useState<Record<string, Record<string, string>>>({})
  const [error, setError] = useState<Record<string, string>>({})
  const [sending, setSending] = useState<Record<string, boolean>>({})
  // Answered here, so its chip goes before the server's event lands.
  const [sent, setSent] = useState<Record<string, true>>({})
  const [focus, setFocus] = useState<string>()
  const [flows, setFlows] = useState<Record<string, Flow>>({})
  const [now, setNow] = useState(() => Date.now())
  const sockets = useRef(new Map<string, WebSocket>())

  // The page's one poll of the Runs, so the dock adds no reads of its own.
  const { runs } = useRuns()

  useEffect(() => {
    const open = sockets.current
    const tick = setInterval(() => setNow(Date.now()), TICK_MS)

    return () => {
      clearInterval(tick)
      open.forEach(ws => ws.close())
      open.clear()
    }
  }, [])

  useEffect(() => {
    const open = sockets.current
    const watch = (runId: string) => {
      if (open.has(runId)) return
      const ws = new WebSocket(socketUrl(runId))
      open.set(runId, ws)
      // The socket replays the run's events first, so a reconnect starts its list afresh.
      setEvents(prev => ({ ...prev, [runId]: [] }))
      ws.onmessage = m => setEvents(prev => ({ ...prev, [runId]: [...(prev[runId] ?? []), JSON.parse(m.data as string) as RunEventLite] }))
      ws.onclose = () => open.delete(runId)
    }
    runs.filter(r => r.status === "running" || r.status === "waiting").forEach(r => watch(r.id))
  }, [runs])

  const questions = pendingQuestions(events).filter(q => !sent[keyOf(q)])
  const runOf = new Map(runs.map(r => [r.id, r]))
  const asked = new Set(questions.map(q => q.runId))
  const wanted = [...new Map(runs.filter(r => asked.has(r.id)).map(r => [versionOf(r), r])).values()]
  const wantedKey = wanted.map(versionOf).join(" ")

  useEffect(() => {
    for (const run of wanted) {
      const version = versionOf(run)
      if (!flowReads.has(version)) flowReads.set(version, api.runFlow(run.id))
      flowReads.get(version)!.then(
        ({ flow }) => setFlows(prev => (prev[version] ? prev : { ...prev, [version]: { name: flow.name, labels: Object.fromEntries(flow.nodes.map(n => [n.id, n.label])) } })),
        () => flowReads.delete(version),
      )
    }
  }, [wantedKey])

  const liveKey = questions.map(keyOf).join(" ")
  useEffect(() => {
    const live = new Set(questions.map(keyOf))
    setMode(s => pruned(s, live))
    setText(s => pruned(s, live))
    setValues(s => pruned(s, live))
    setError(s => pruned(s, live))
    setSending(s => pruned(s, live))
  }, [liveKey])

  // The server's events lag an answer; once it no longer asks, the optimistic mark can go.
  const askedKey = pendingQuestions(events).map(keyOf).join(" ")
  useEffect(() => {
    setSent(s => pruned(s, new Set(askedKey.split(" "))))
  }, [askedKey])

  const contextOf = (q: Question): QuestionContext => {
    const run = runOf.get(q.runId)
    const flow = run && flows[versionOf(run)]
    const { key } = splitSubject(run?.subject)

    return {
      label: flow?.labels[q.nodeId] || q.nodeId,
      ...((flow?.name ?? run?.flowId) && { flow: flow?.name ?? run?.flowId }),
      ...(key && { key }),
      ...(run?.subject && { subject: run.subject }),
    }
  }

  // Only one question is maximised at a time: maximising one turns any other back into a window.
  const setModeOf = useCallback((key: string, next?: Mode) => setMode(s => {
    const rest = Object.fromEntries(Object.entries(s).filter(([k]) => k !== key).map(([k, m]) => [k, next === "max" && m === "max" ? "open" : m])) as Record<string, Mode>

    return next ? { ...rest, [key]: next } : rest
  }), [])

  // A choice posts its string, a pick its ticked choices, a form its fields by name, and free text what was typed.
  const send = async (q: Question, answer: HumanAnswer) => {
    const key = keyOf(q)
    setSending(s => ({ ...s, [key]: true }))
    setError(s => without(s, key))
    const result = await sendAnswer(q, answer)
    setSending(s => without(s, key))
    if (result.ok) {
      setSent(s => ({ ...s, [key]: true }))
      setMode(s => without(s, key))
      setText(s => without(s, key))
      setValues(s => without(s, key))
    } else {
      // A refusal shows in the window, so a chip opens to show it.
      setError(s => ({ ...s, [key]: result.error }))
      setMode(s => (s[key] ? s : { ...s, [key]: "open" }))
    }
  }

  const windowOf = (q: Question, m: Mode) => {
    const key = keyOf(q)

    return (
      <QuestionWindow
        key={key}
        q={q}
        id={key}
        context={contextOf(q)}
        now={now}
        maximised={m === "max"}
        ledTo={ledTo(events[q.runId] ?? [], q)}
        text={text[key] ?? ""}
        onText={t => setText(s => ({ ...s, [key]: t }))}
        values={values[key] ?? {}}
        onValue={(name, value) => setValues(v => ({ ...v, [key]: { ...v[key], [name]: value } }))}
        onSend={answer => void send(q, answer)}
        sending={!!sending[key]}
        error={error[key]}
        onMinimise={() => setModeOf(key)}
        onMaximise={() => { setModeOf(key, "max"); setFocus(key) }}
        onRestore={() => setModeOf(key, "open")}
        focusPrompt={focus === key}
        onFocused={() => setFocus(undefined)}
      />
    )
  }

  if (!questions.length) return null
  const open = questions.filter(q => mode[keyOf(q)] === "open")
  const max = questions.find(q => mode[keyOf(q)] === "max")
  const chips = questions.filter(q => !mode[keyOf(q)]).map(q => ({ q, id: keyOf(q), context: contextOf(q) }))
  // An open window takes the room of about two chips, so more fold into "+N more" while windows are open.
  const shown = Math.max(1, CHIPS - 2 * open.length)

  return (
    <>
      {/* Wraps upward rather than running off the left edge, so every chip stays in reach with windows open. */}
      <div className="fixed right-4 bottom-4 z-20 flex max-w-[calc(100vw-2rem)] flex-row-reverse flex-wrap-reverse items-end gap-2">
        {open.map(q => windowOf(q, "open"))}
        {chips.slice(0, shown).map(c => <QuestionChip key={c.id} q={c.q} id={c.id} context={c.context} now={now} onOpen={() => setModeOf(c.id, "open")} />)}
        {chips.length > shown && <MoreChip items={chips.slice(shown)} now={now} onOpen={id => setModeOf(id, "open")} />}
      </div>
      {max && windowOf(max, "max")}
    </>
  )
}
