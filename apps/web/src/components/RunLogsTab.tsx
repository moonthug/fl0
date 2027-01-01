import type { Flow, HumanAnswer } from "@fl0/graph"
import { Search } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import type { LimitsInForce } from "../lib/api.ts"
import { pendingQuestions, type Question, type RunEventLite } from "../lib/questions.ts"
import type { Part } from "../lib/attempts.ts"
import type { LogsFilter } from "../lib/route.ts"
import { nodeAttempts, nodeSpentUsd, passAttempts, runTrigger, type RunEventView, type RunSummary } from "../lib/runLog.ts"
import { isLive, type RunOverlay } from "../lib/runOverlay.ts"
import { useLogs } from "../lib/useLogs.ts"
import { AnswerControls } from "./AnswerControls.tsx"
import { sendAnswer } from "./HumanQuestions.tsx"
import { NodeLimits } from "./NodeLimits.tsx"
import { nodeIn, NodeText, type NodeOf } from "./NodeName.tsx"
import { NodePanel } from "./NodePanel.tsx"
import { childrenOf } from "../lib/childRuns.ts"
import { attemptsOfLine, isGoing, type RowAttempt, type RowLine } from "../lib/rounds.ts"
import { NODE_TYPES, Picker, RowHeadings } from "./LogRows.tsx"
import { RunRows, type RowRef } from "./RunRows.tsx"
import { SubflowNote } from "./SubflowNote.tsx"
import { typeName } from "../nodes/typeName.ts"

// What a Run's Logs tab filters by, kept in the URL.
export type RunLogsFilter = Pick<LogsFilter, "level" | "q" | "nodeType">

type Props = {
  run: RunSummary
  overlay: RunOverlay
  events: RunEventView[]
  limits?: LimitsInForce
  onLimitsChanged(): void
  // A Node picked on the Flow tab, whose row opens here; n tells one pick of a Node from the next.
  focus?: { id: string; n: number }
  // The Flow's Nodes, so a picked Node the Run never reached still gets a row.
  flowNodes?: { id: string; label?: string; type: string }[]
  // The Flow the Run ran, so a Node's Output names where it went and its schema.
  flow?: Flow
  // The level, search and Node type from the URL; following another link to the Run changes them.
  level?: LogsFilter["level"]
  q?: string
  nodeType?: string
  // A filter changed here, for the URL to keep.
  onFilter?(filter: RunLogsFilter): void
  // A row opened or closed by hand, so the URL holds it; rows opened for the live or failing Node aren't reported.
  // attempt is which of the Node's attempts, when it has more than one.
  onOpen?(id: string | undefined, attempt?: number): void
  // Whether the Run's past Events are all in; until then what the tab follows changes only because they arrive.
  replayed?: boolean
  // The Node a link names, and the attempt and part of it to open on.
  linked?: Pick<LogsFilter, "node" | "attempt" | "part">
  // An attempt or part picked in an open row's panel, for the URL to keep.
  onShown?(nodeId: string, attempt: number | undefined, part: Part): void
}

// The Node the Run is on now: the newest step still going, or the newest step.
function liveNode(overlay: RunOverlay): string | undefined {
  const going = overlay.steps.findLast(s => s.status.kind === "running" || s.status.kind === "waiting")

  return (going ?? overlay.steps.at(-1))?.nodeId
}

// How many of the Run's Events are the Node's, so its attempts are read again as it logs or moves on.
const nodeEvents = (events: RunEventView[], nodeId: string) => events.filter(e => "nodeId" in e && e.nodeId === nodeId).length

const failedNode = (overlay: RunOverlay) => overlay.steps.findLast(s => s.status.kind === "failed")?.nodeId

// One Run's Node rows, as the Logs page draws them; any row opens in place to what the Node did.
// The open row is the live Node while the Run goes, else the one that failed; a row picked by hand or on the canvas stays open until the live Node moves on or the Run fails.
export function RunLogsTab({ run, overlay, events, limits, onLimitsChanged, focus, flowNodes, flow, level: urlLevel, q: urlQ, nodeType: urlNodeType, onFilter, onOpen = () => {}, replayed = true, linked: link, onShown }: Props) {
  const fromUrl: RunLogsFilter = { level: urlLevel, q: urlQ, nodeType: urlNodeType }
  const [shown, setShown] = useState(fromUrl)
  // Another link to this Run brings its own filters, which replace those set here.
  const [linked, setLinked] = useState(fromUrl)
  if (linked.level !== urlLevel || linked.q !== urlQ || linked.nodeType !== urlNodeType) {
    setLinked(fromUrl)
    setShown(fromUrl)
  }
  const { level, q, nodeType } = shown
  const change = (part: RunLogsFilter) => {
    const next = { ...shown, ...part }
    if (next.level === level && next.q === q && next.nodeType === nodeType) return
    setShown(next)
    onFilter?.({ ...(next.level && { level: next.level }), ...(next.q && { q: next.q }), ...(next.nodeType && { nodeType: next.nodeType }) })
  }
  const setQ = (next: string | undefined) => change({ q: next })
  // The search box is typed in, so a search from another link is put into it by hand.
  const search = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (search.current && document.activeElement !== search.current) search.current.value = q ?? ""
  }, [q])
  const live = isLive(overlay)
  const filter = useMemo<LogsFilter>(() => ({ run: run.id, ...(level && { level }), ...(nodeType && { nodeType }), ...(q && { q }) }), [run.id, level, nodeType, q])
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

  const auto = live ? liveNode(overlay) : failedNode(overlay) ?? nodes.find(n => n.state === "failed")?.nodeId
  const [chosen, setChosen] = useState<{ id?: string; attempt?: number; picked?: boolean } | undefined>(focus && { id: focus.id, picked: true })

  // When what the tab follows moves on, a row chosen before gives way to it.
  const following = live ? `live:${liveNode(overlay)}` : `ended:${failedNode(overlay)}`
  const [followed, setFollowed] = useState(following)
  // Counts the rows given way, so the URL stops naming one that is no longer open.
  const [gaveWay, setGaveWay] = useState(0)
  if (followed !== following) {
    setFollowed(following)
    // The replay of the Run's past is not it moving on, so a row the URL names stays open through it.
    if (replayed) {
      if (chosen?.id) setGaveWay(n => n + 1)
      setChosen(undefined)
    }
  }
  useEffect(() => {
    if (gaveWay) onOpen(undefined)
    // onOpen changes with each render; only a row giving way matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gaveWay])

  // Each pick on the canvas opens its row, the same Node picked again included.
  const [focused, setFocused] = useState(focus)
  if (focused !== focus) {
    setFocused(focus)
    setChosen(focus && { id: focus.id, picked: true })
  }

  // A row opened by tracing a value to it shows its Output.
  const [traced, setTraced] = useState<string>()
  // A Node the filters leave out may still have run, so only one the Run never reached gets a row of its own.
  const unreached = focus && !nodes.some(n => n.nodeId === focus.id) && !overlay.nodes[focus.id] ? flowNodes?.find(n => n.id === focus.id) : undefined
  const rows: RowLine[] = unreached
    ? [...nodes, { nodeId: unreached.id, label: unreached.label || unreached.id, type: unreached.type, state: "unreached", reason: "not reached", costUsd: 0, attempts: 0 }]
    : nodes
  // The Flow names every Node; until it loads, the rows name those that ran.
  const nodeOf: NodeOf = id => nodeIn(flow)(id) ?? rows.find(r => r.nodeId === id)
  // Only a Node with a row in this Run can be opened.
  const canTrace = (id: string) => rows.some(r => r.nodeId === id)
  const trace = (id: string) => {
    if (!canTrace(id)) return
    setTraced(id)
    setChosen({ id })
    onOpen(id)
  }
  const attemptsOf = (id: string) => rows.filter(r => r.nodeId === id).flatMap(attemptsOfLine)
  // The open row: the attempt clicked or linked to, else the Node's latest, which moves on as the Node is tried again.
  const openId = chosen ? chosen.id : auto
  const wanted = chosen?.attempt ?? (openId !== undefined && link?.node === openId ? link.attempt : undefined)
  const open: RowRef | undefined = openId === undefined ? undefined : { nodeId: openId, ...(attemptsOf(openId).some(a => a.attempt === wanted) && { attempt: wanted }) }
  const toggle = ({ nodeId, attempt }: RowRef, opening: boolean) => {
    const many = attemptsOf(nodeId).length > 1
    setTraced(undefined)
    setChosen(opening ? { id: nodeId, ...(many && { attempt }) } : {})
    if (opening && many) onOpen(nodeId, attempt)
    else onOpen(opening ? nodeId : undefined)
  }
  const trigger = runTrigger(events)
  const questions = pendingQuestions({ [run.id]: events as RunEventLite[] })

  // A subflow's row says what its child Run is doing; a finished child is read only once its row is open.
  const subflowNote = (node: RowLine, attempt: RowAttempt) => {
    if (node.type !== "subflow") return undefined
    const children = childrenOf(events, node.nodeId, node.attemptLines && attempt.attempt)
    if (!children.length) return undefined
    const isOpen = open?.nodeId === node.nodeId && attempt.attempt === (open.attempt ?? attemptsOfLine(node).at(-1)!.attempt)

    return <SubflowNote children={children} live={live && isGoing(attempt)} on={isOpen} fallback={attempt.reason && <span className="line-clamp-2 min-w-0 break-words" title={attempt.reason}><NodeText text={attempt.reason} nodeOf={nodeOf} /></span>} />
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-base-300 px-4 py-2">
        <Picker label="Level" value={level} all="everything" options={[["warn", "warnings and failures"], ["fail", "failures only"]]} onChange={value => change({ level: value as LogsFilter["level"] })} />
        <Picker label="Node type" value={nodeType} options={NODE_TYPES.map(t => [t, typeName(t)])} onChange={value => change({ nodeType: value })} />
        <label className="input input-sm w-64">
          <Search className="size-4 opacity-50" aria-hidden />
          <input ref={search} type="search" aria-label="Search" placeholder="search…" defaultValue={q} onKeyDown={e => e.key === "Enter" && setQ(e.currentTarget.value.trim() || undefined)} onBlur={e => setQ(e.currentTarget.value.trim() || undefined)} />
        </label>
      </div>
      <div className="@container min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {error && <div role="alert" className="alert alert-error">{error}</div>}
        {reason && <p className="px-2 pt-2 text-sm text-error"><NodeText text={reason} nodeOf={nodeOf} /></p>}
        {!error && !rows.length && <p className="p-8 text-center text-base-content/50">Nothing logged for this Run{level || q ? " for these filters" : " yet"}.</p>}
        {rows.length > 0 && <RowHeadings />}
        <RunRows runId={run.id} nodes={rows} nodeOf={nodeOf} picked={!chosen || chosen.picked ? open : undefined} reveal={focused} open={open} onToggle={toggle} saysOf={subflowNote}>
          {(node, attempt, last) => {
            const question = last && questions.find(x => x.nodeId === node.nodeId)

            return (
              <>
                {/* Keyed by the question, so an answer typed for one never carries over to the next pass's. */}
                {question && <NodeQuestion key={`${question.nodeId}/${question.until}/${question.question}`} q={question} />}
                {last && limits?.nodes[node.nodeId] && (
                  <NodeLimits key={`${limits.runId}:${node.nodeId}`} runId={limits.runId} nodeId={node.nodeId} limits={limits.nodes[node.nodeId]!} spentUsd={nodeAttempts(events, node.nodeId).at(-1)?.costUsd ?? 0} totalUsd={nodeSpentUsd(events, node.nodeId)} attemptsUsed={passAttempts(events, node.nodeId)} finished={!live} onChanged={onLimitsChanged} />
                )}
                <NodePanel
                  runId={run.id} nodeId={node.nodeId} label={node.label} type={node.type} flow={flow} live={live} version={nodeEvents(events, node.nodeId)} linkable bare
                  {...(link?.node === node.nodeId && { attempt: link.attempt, part: link.part })}
                  {...(attemptsOf(node.nodeId).length > 1 && { attempt: attempt.attempt })}
                  {...(traced === node.nodeId && { part: "output" as const })}
                  onTrace={trace} canTrace={canTrace} trigger={trigger}
                  onShown={(shownAttempt, part) => onShown?.(node.nodeId, shownAttempt, part)}
                />
              </>
            )
          }}
        </RunRows>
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
