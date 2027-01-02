import { CircleCheck, CircleDot, CircleUser, CircleX, Loader, Minus } from "lucide-react"
import { useEffect, useRef, useState, type ReactNode } from "react"
import { fetchAttempts, type Attempt, type AttemptLogEntry } from "../../lib/attempts.ts"
import { childRunsOf, currentStep, failedStep, firstRunning, itemName, liveLine, quiet, type ChildRun, type LiveLine, type Step, type StepState } from "../../lib/childRuns.ts"
import { formatDuration, useClock } from "../../lib/duration.ts"
import { formatRoute } from "../../lib/route.ts"
import { runTrigger, type RunEventView } from "../../lib/runLog.ts"
import { useAttemptLog } from "../../lib/useAttemptLog.ts"
import { innerChild, useChildRun, type ChildRunView } from "../../lib/useChildRun.ts"
import { Live } from "../SubflowNote.tsx"
import { partsOf } from "../NodePanel.tsx"
import { duration } from "../LogRows.tsx"
import { TypeChip } from "../TypeChip.tsx"
import { ProcessPart } from "./ProcessPart.tsx"

const STEP_ICON: Record<StepState, { Icon: typeof Loader; className: string }> = {
  running: { Icon: Loader, className: "size-4 animate-spin text-info" },
  waiting: { Icon: CircleUser, className: "size-4 text-warning" },
  finished: { Icon: CircleCheck, className: "size-4 text-success" },
  failed: { Icon: CircleX, className: "size-4 text-error" },
  stopped: { Icon: CircleDot, className: "size-4 text-base-content/60" },
  next: { Icon: Minus, className: "size-4 text-base-content/40" },
}

// A subflow Node's Process: a line per item, the picked child's steps, then the picked step's log drawn as that Node's own Process is.
// concurrency is how many of its children run at a time, for the queued ones' lines.
// A log with more pages is read whole first, as a child's last word on how it went may sit past the first page.
export function SubflowProcess({ entries, concurrency = 1, hasMore = false, readAll }: {
  entries: AttemptLogEntry[]
  concurrency?: number
  hasMore?: boolean
  readAll?: () => Promise<unknown>
}) {
  const children = childRunsOf(entries)
  const [picked, setPicked] = useState<number>()
  const [readError, setReadError] = useState<string>()
  const [again, setAgain] = useState(0)
  const reading = hasMore && readAll !== undefined
  useEffect(() => {
    if (!reading) return
    setReadError(undefined)
    readAll().catch((err: Error) => setReadError(err.message))
    // readAll is new each render; a read is wanted only when more pages appear or on retry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reading, again])
  if (reading) {
    return readError
      ? (
        <p role="alert" className="flex items-center gap-2 px-3 py-1 text-sm text-error">
          ✕ {readError}
          <button type="button" className="btn btn-ghost btn-xs" onClick={() => setAgain(n => n + 1)}>retry</button>
        </p>
      )
      : <p className="p-4 text-sm opacity-50">Reading its child Runs…</p>
  }
  const opening = firstRunning(children) ?? children.find(c => c.status === "failed") ?? children.at(-1)
  const child = children.find(c => c.index === picked) ?? opening
  const total = children[0]?.total ?? 0
  if (!child) return <p className="p-4 text-sm opacity-60">No child Run yet.</p>

  return (
    <div className="flex flex-col">
      {total > 1 && (
        <ul aria-label="Child Runs" className="divide-y divide-base-300 border-b border-base-300">
          {Array.from({ length: total }, (_, index) => {
            const c = children.find(k => k.index === index)
            return (
              <li key={index}>
                {c
                  ? <ChildLine child={c} picked={c.index === child.index} onPick={() => setPicked(c.index)} />
                  : (
                    <button type="button" disabled className={LINE}>
                      <Minus className="size-4 text-base-content/40" aria-hidden />
                      <span className="w-40 shrink-0 truncate font-medium opacity-60">item {index + 1}</span>
                      <span className="opacity-60">queued: {concurrency} run at a time</span>
                    </button>
                  )}
              </li>
            )
          })}
        </ul>
      )}
      <ChildProcess key={child.runId} child={child} />
    </div>
  )
}

const LINE = "flex w-full items-center gap-3 px-3 py-1.5 text-left text-xs"
const RUN_ICON: Record<ChildRun["status"], StepState> = { running: "running", succeeded: "finished", failed: "failed", stopped: "stopped" }

// One child Run's line: its item, a part per step, what it is doing now or how it went, and how long it has taken.
function ChildLine({ child, picked, onPick }: { child: ChildRun; picked: boolean; onPick(): void }) {
  const view = useChildRun(child.runId, true, child.status !== "running")
  const running = view.status === "running" || view.status === "waiting"
  const now = useClock(running)
  const inner = innerChild(view)
  const name = itemName(runTrigger(view.events), child.index)
  const from = view.events[0]?.at
  const to = view.events.findLast(e => e.kind === "run.finished")?.at
  const took = from ? (running || !to ? now : Date.parse(to)) - Date.parse(from) : undefined
  const { Icon, className } = STEP_ICON[running ? "running" : RUN_ICON[child.status]]
  const doing = (line?: LiveLine) => {
    if (!running) {
      const failed = failedStep(view.steps)
      return view.status === "succeeded" ? <span className="opacity-70">passed</span> : failed ? <span className="truncate text-error">{failed.label}{failed.reason ? ` ${failed.reason}` : ""}</span> : <span className="opacity-70">{view.status}</span>
    }
    if (!line) return <span className="opacity-60">starting</span>
    if (line.waiting) return <a className="link truncate text-warning" href={line.questionLink}>{line.path.join(" › ")} is waiting on you</a>

    return (
      <span className="flex min-w-0 flex-1 items-center gap-2">
        <span className="shrink-0 font-medium">{line.path.join(" › ")}</span>
        {line.line && <span className="truncate font-mono">{line.line}</span>}
        {line.at && <span className="ml-auto shrink-0 font-mono opacity-50" aria-hidden>{formatDuration(Math.max(0, now - Date.parse(line.at)))}</span>}
      </span>
    )
  }

  // The button picking the line lies under it, so a question's link on the line is its own stop, not inside the button.
  return (
    <div className={`relative ${LINE} ${picked ? "bg-base-200" : "hover:bg-base-200"}`}>
      <button type="button" aria-pressed={picked} aria-label={`${name}, ${view.status}`} className="absolute inset-0 cursor-pointer" onClick={onPick} />
      <span className="pointer-events-none relative flex min-w-0 flex-1 items-center gap-3 [&_a]:pointer-events-auto">
        <Icon className={className} aria-hidden />
        <span className="w-40 shrink-0 truncate font-medium" title={name}>{name}</span>
        <span aria-hidden className="flex h-1 w-24 shrink-0 gap-0.5">
          {view.steps.map(s => <span key={s.nodeId} data-part={s.state} className={`h-full flex-1 rounded-xs ${PART[s.state]}`} />)}
        </span>
        {inner ? <Live runId={inner} on render={l => doing(liveLine(view.steps, l, child.runId))} /> : doing(liveLine(view.steps, undefined, child.runId))}
        {took !== undefined && <span className="ml-auto shrink-0 font-mono opacity-60" aria-hidden>{duration(took)}</span>}
      </span>
    </div>
  )
}

const PART: Record<StepState, string> = { running: "bg-info", waiting: "bg-warning", finished: "bg-success", failed: "bg-error", stopped: "bg-base-content/30", next: "bg-base-content/15" }

// One Run down a chain of running Subflow steps, and the step it is on.
type Link = { runId: string; view: ChildRunView; step?: Step }

// Follows a running Subflow step's child down to the Node doing the work, handing the whole chain to render.
function Follow({ runId, chain, render }: { runId: string; chain: Link[]; render(chain: Link[]): ReactNode }) {
  const view = useChildRun(runId, true)
  const link = { runId, view, step: currentStep(view.steps) }
  const inner = link.step?.type === "subflow" && link.step.state === "running" ? innerChild(view) : undefined
  if (inner) return <Follow runId={inner} chain={[...chain, link]} render={render} />

  return <>{render([...chain, link])}</>
}

function ChildProcess({ child }: { child: ChildRun }) {
  const view = useChildRun(child.runId, true, child.status !== "running")
  const current = currentStep(view.steps)
  // Unpicked, the panel follows the running step to the next; a step picked by hand holds until the running one is picked again.
  const [held, setHeld] = useState<string>()
  const step = view.steps.find(s => s.nodeId === held) ?? current ?? view.steps.findLast(s => s.state !== "next")
  const pick = (s: Step) => setHeld(s.nodeId === current?.nodeId ? undefined : s.nodeId)
  const now = useClock(view.status === "running" || view.status === "waiting")
  // A running Subflow step being followed opens out to its child's step, and that step's log is shown.
  const inner = step && step === current && step.type === "subflow" && step.state === "running" ? innerChild(view) : undefined

  const chip = (s: Step, on: boolean, onClick?: () => void) => {
    const { Icon, className } = STEP_ICON[s.state]
    const took = s.durationMs ?? (s.startedAt && (s.state === "running" || s.state === "waiting") ? now - Date.parse(s.startedAt) : undefined)

    return (
      <button
        type="button" aria-pressed={on} disabled={s.state === "next"}
        aria-label={`${s.label}, ${s.state}${took !== undefined ? `, ${duration(took)}` : ""}${s.visits > 1 ? `, ran ${s.visits} times` : ""}`}
        className={`btn btn-xs gap-1 ${on ? "btn-active border-base-content/30" : "btn-ghost"} ${s.state === "next" ? "opacity-60" : ""}`}
        onClick={onClick}
      >
        <Icon className={className} aria-hidden />
        <TypeChip type={s.type} />
        <span>{s.label}</span>
        {took !== undefined && <span className="font-mono opacity-60">{duration(took)}</span>}
        {s.visits > 1 && <span className="font-mono text-warning">×{s.visits}</span>}
      </button>
    )
  }

  // chain: the inner Runs the followed step opens out to, the deepest last.
  const body = (chain: Link[]) => {
    const deepest = chain.at(-1)
    // The line read up from the deepest Run followed, so a question inside a Subflow links to the Run that asks it.
    const line = liveLine(view.steps, chain.reduceRight<LiveLine | undefined>((inner, link) => liveLine(link.view.steps, inner, link.runId), undefined), child.runId)
    return (
      <>
        <div className="flex flex-wrap items-center gap-2 border-b border-base-300 px-3 py-2">
          <div role="group" aria-label="Steps" className="flex flex-wrap items-center gap-1">
            {view.steps.map((s, i) => (
              <span key={s.nodeId} className="flex items-center gap-1">
                {i > 0 && <span aria-hidden className="h-px w-4 bg-base-300" />}
                {chip(s, s.nodeId === step?.nodeId && !deepest, () => pick(s))}
                {s.nodeId === step?.nodeId && chain.map(link => link.step && (
                  <span key={link.runId} className="flex items-center gap-1">
                    <span aria-hidden className="opacity-50">›</span>
                    {chip(link.step, link === deepest, () => setHeld(undefined))}
                  </span>
                ))}
              </span>
            ))}
          </div>
          {line?.waiting && line.questionLink && <a className="link text-xs text-warning" href={line.questionLink}>{line.path.join(" › ")} is waiting on you</a>}
          <a className="btn btn-sm ml-auto" href={formatRoute({ page: "runs", runId: child.runId })}>Open its Run ↗</a>
        </div>
        {deepest?.step && deepest.step.state !== "next"
          ? <StepLog key={`${deepest.runId}:${deepest.step.nodeId}`} runId={deepest.runId} step={deepest.step} events={deepest.view.events} now={now} />
          : !deepest && step && step.state !== "next"
            ? <StepLog key={step.nodeId} runId={child.runId} step={step} events={view.events} now={now} />
            : <p className="p-4 text-sm opacity-60">Starting…</p>}
      </>
    )
  }

  return inner ? <Follow runId={inner} chain={[]} render={body} /> : body([])
}

// The Events that start or end one of a step's attempts; its log lines come over the socket, so they never read the attempts again.
const BOUNDARY = new Set(["node.started", "node.retrying", "node.finished", "node.failed", "node.timed-out", "node.waiting"])

// The step's lines the socket sent past those read, so a running step's log grows without a request per line.
function liveTail(events: readonly RunEventView[], nodeId: string, read: readonly AttemptLogEntry[]): AttemptLogEntry[] {
  const mine = events.filter(e => e.nodeId === nodeId)
  const from = mine.findLastIndex(e => e.kind === "node.started")
  const logged = mine.slice(from + 1).filter(e => e.kind === "node.log")

  // The attempt's log holds its node.log Events in order, so those past the count read are new; times can share a millisecond.
  return logged.slice(read.length).map(e => ({ at: e.at, ...(e as Extract<RunEventView, { kind: "node.log" }>).entry }) as AttemptLogEntry)
}

function StepLog({ runId, step, events, now }: { runId: string; step: Step; events: readonly RunEventView[]; now: number }) {
  const [attempts, setAttempts] = useState<Attempt[]>()
  const [error, setError] = useState<string>()
  const [again, setAgain] = useState(0)
  const version = events.filter(e => e.nodeId === step.nodeId && BOUNDARY.has(e.kind)).length
  useEffect(() => {
    let gone = false
    fetchAttempts(runId, step.nodeId).then(
      a => { if (!gone) { setAttempts(a); setError(undefined) } },
      (e: Error) => { if (!gone) setError(e.message) },
    )
    return () => { gone = true }
  }, [runId, step.nodeId, version, again])
  const attempt = attempts?.at(-1)
  const following = step.state === "running" || step.state === "waiting"
  const log = useAttemptLog(runId, step.nodeId, attempt, following)
  // Lines that came live stay once the step ends, until a read holds them, in case that read fails.
  const followed = useRef(following)
  followed.current ||= following
  const entries = followed.current ? [...log.entries, ...liveTail(events, step.nodeId, log.entries)] : log.entries
  const silent = quiet(step, now)
  const failure = error && (
    <p role="alert" className="flex items-center gap-2 px-3 py-1 text-sm text-error">
      ✕ {error}
      <button type="button" className="btn btn-ghost btn-xs" onClick={() => setAgain(n => n + 1)}>retry</button>
    </p>
  )
  if (!attempt) return failure || <p className="p-4 text-sm opacity-50">Loading…</p>

  return (
    <>
      {failure}
      {silent && <p className="px-3 py-1 font-mono text-xs text-warning">{silent}</p>}
      <ProcessPart key={`${step.nodeId}:${attempt.attempt}`} nodeId={step.nodeId} attempt={attempt} entries={entries} hasMore={log.hasMore} onLoadMore={log.loadMore} error={log.error} onRetry={log.retry} following={following} parts={partsOf(step.type)} />
    </>
  )
}
