import type { HumanAnswer } from "@fl0/graph"
import { Search } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import type { LimitsInForce } from "../lib/api.ts"
import { pendingQuestions, type Question, type RunEventLite } from "../lib/questions.ts"
import type { LogsFilter } from "../lib/route.ts"
import { nodeAttempts, nodeSpentUsd, passAttempts, type RunEventView, type RunSummary } from "../lib/runLog.ts"
import { isLive, type RunOverlay } from "../lib/runOverlay.ts"
import { useLogs } from "../lib/useLogs.ts"
import { AnswerControls } from "./AnswerControls.tsx"
import { sendAnswer } from "./HumanQuestions.tsx"
import { NodeLogDetail } from "./NodeLogDetail.tsx"
import { NodeRow, Picker } from "./LogRows.tsx"

type Props = {
  run: RunSummary
  overlay: RunOverlay
  events: RunEventView[]
  limits?: LimitsInForce
  onLimitsChanged(): void
  // A Node picked on the Flow tab, whose row opens here.
  focus?: string
}

// The Node the Run is on now: the newest step still going, or the newest step.
function liveNode(overlay: RunOverlay): string | undefined {
  const going = overlay.steps.findLast(s => s.status.kind === "running" || s.status.kind === "waiting")

  return (going ?? overlay.steps.at(-1))?.nodeId
}

// One Run's Node rows, as the Logs page draws them; any row opens in place to what the Node did.
// Until a row is opened by hand, the open one is the Node picked on the canvas, else the live Node while the Run goes, else the one that failed.
export function RunLogsTab({ run, overlay, events, limits, onLimitsChanged, focus }: Props) {
  const [level, setLevel] = useState<LogsFilter["level"]>()
  const [q, setQ] = useState<string>()
  const live = isLive(overlay)
  const filter = useMemo<LogsFilter>(() => ({ run: run.id, ...(level && { level }), ...(q && { q }) }), [run.id, level, q])
  const { entries, error, refresh } = useLogs(filter, live)

  // The Run's stream says it ended before /ws/logs next looks, so its last lines are read once more.
  const wasLive = useRef(live)
  useEffect(() => {
    if (wasLive.current && !live) void refresh()
    wasLive.current = live
    // refresh changes with each render; only the Run ending matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live])
  const group = entries.find(e => e.kind === "run" && e.run.id === run.id)
  const nodes = group?.kind === "run" ? group.nodes : []
  const reason = group?.kind === "run" && group.run.status !== "succeeded" && !nodes.some(n => n.state === "failed") ? group.run.reason : undefined

  const [chosen, setChosen] = useState<{ id?: string }>()
  const auto = focus ?? (live ? liveNode(overlay) : nodes.find(n => n.state === "failed")?.nodeId)
  const open = chosen ? chosen.id : auto
  const questions = pendingQuestions({ [run.id]: events as RunEventLite[] })

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-base-300 px-4 py-2">
        <Picker label="Level" value={level} all="everything" options={[["warn", "warnings and failures"], ["fail", "failures only"]]} onChange={value => setLevel(value as LogsFilter["level"])} />
        <label className="input input-sm w-64">
          <Search className="size-4 opacity-50" aria-hidden />
          <input type="search" aria-label="Search" placeholder="search…" onKeyDown={e => e.key === "Enter" && setQ(e.currentTarget.value.trim() || undefined)} onBlur={e => setQ(e.currentTarget.value.trim() || undefined)} />
        </label>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-2">
        {error && <div role="alert" className="alert alert-error">{error}</div>}
        {reason && <p className="mb-1 text-sm text-error">{reason}</p>}
        {!error && !nodes.length && <p className="p-8 text-center text-base-content/50">Nothing logged for this Run{level || q ? " for these filters" : " yet"}.</p>}
        <ul>
          {nodes.map(node => {
            const question = questions.find(x => x.nodeId === node.nodeId)

            return (
              <NodeRow key={node.nodeId} runId={run.id} node={node} picked={!chosen && node.nodeId === auto} expandable open={node.nodeId === open} onToggle={() => setChosen({ id: node.nodeId === open ? undefined : node.nodeId })}>
                {question && <NodeQuestion q={question} />}
                <NodeLogDetail
                  nodeId={node.nodeId}
                  attempts={nodeAttempts(events, node.nodeId)}
                  attemptsUsed={passAttempts(events, node.nodeId)}
                  totalUsd={nodeSpentUsd(events, node.nodeId)}
                  limits={limits?.nodes[node.nodeId] && limits}
                  finished={!live}
                  onLimitsChanged={onLimitsChanged}
                />
              </NodeRow>
            )
          })}
        </ul>
      </div>
    </div>
  )
}

// A waiting Human Node's question, answered here as in its toast.
function NodeQuestion({ q }: { q: Question }) {
  const [values, setValues] = useState<Record<string, string>>({})
  const [text, setText] = useState("")
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string>()

  const send = async (answer: HumanAnswer) => {
    setSending(true)
    const result = await sendAnswer(q, answer)
    setSending(false)
    setError(result.ok ? undefined : result.error)
  }

  return (
    <section className="rounded-box border border-warning/40 bg-warning/10 p-3" aria-label="Question">
      <p className="text-xs opacity-70">Asks, until {new Date(q.until).toLocaleString()}</p>
      <p className="mt-1 font-semibold whitespace-pre-wrap">{q.question}</p>
      <AnswerControls q={q} small={false} values={values} onValue={(name, value) => setValues(v => ({ ...v, [name]: value }))} onSend={answer => void send(answer)} sending={sending} />
      {!q.options && (
        <div className="mt-2 flex items-end gap-2">
          <textarea className="textarea w-full" rows={2} aria-label="Your answer" placeholder="Your answer" value={text} onChange={e => setText(e.target.value)} />
          <button type="button" className="btn btn-primary btn-sm" disabled={sending || !text.trim()} onClick={() => void send(text)}>Submit</button>
        </div>
      )}
      {error && <p className="mt-2 text-sm text-error">{error}</p>}
    </section>
  )
}
