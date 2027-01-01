import { ChevronRight, CircleCheck, CircleDot, CircleUser, CircleX, CornerDownRight, Hourglass, Loader, Minus, Repeat, RotateCcw, type LucideIcon } from "lucide-react"
import { useEffect, useRef, useState, type ReactNode } from "react"
import { fetchNodeOutput, formatCost } from "../lib/logs.ts"
import { formatDuration } from "../lib/duration.ts"
import { attemptsOfLine, isGoing, tookMs, type Counts, type RowAttempt, type RowLine, type RowState } from "../lib/rounds.ts"
import { NodeText, type NodeOf } from "./NodeName.tsx"
import { TypeChip } from "./TypeChip.tsx"

// The rows the Logs page draws, shared with a Run's Logs tab.

export const STATE_ICON: Record<RowState, { Icon: LucideIcon; className: string }> = {
  finished: { Icon: CircleCheck, className: "size-4 shrink-0 text-success" },
  failed: { Icon: CircleX, className: "size-4 shrink-0 text-error" },
  running: { Icon: Loader, className: "size-4 shrink-0 animate-spin text-info" },
  waiting: { Icon: CircleUser, className: "size-4 shrink-0 text-warning" },
  unreached: { Icon: Minus, className: "size-4 shrink-0 text-base-content/40" },
}

export const RUN_ICON: Record<string, { Icon: LucideIcon; className: string }> = {
  succeeded: { Icon: CircleCheck, className: "size-4 text-success" },
  failed: { Icon: CircleX, className: "size-4 text-error" },
  running: { Icon: Loader, className: "size-4 animate-spin text-info" },
  waiting: { Icon: CircleUser, className: "size-4 text-warning" },
  stopped: { Icon: CircleDot, className: "size-4 text-base-content/60" },
}

export const STATUS_BADGE: Record<string, string> = {
  succeeded: "badge badge-xs badge-success badge-soft", failed: "badge badge-xs badge-error badge-soft", running: "badge badge-xs badge-neutral",
  waiting: "badge badge-xs badge-warning badge-soft", stopped: "badge badge-xs badge-ghost",
}

const clock = (at: number | string) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })

export const duration = (ms?: number) => (ms === undefined ? "" : ms < 10000 ? `${(ms / 1000).toFixed(1)}s` : formatDuration(ms))

export function Time({ at }: { at: number | string }) {
  return <time className="shrink-0 font-mono text-xs text-base-content/60" dateTime={new Date(at).toISOString()}>{clock(at)}</time>
}

// Every row and the headings above them share these columns, so they line up across Runs too: fold, time, state, Node, took, cost, counts, exit, note.
// In a narrow pane (the nearest @container) a row keeps the fold, state, Node, took and cost, and the time where it fits; an opened attempt says the rest.
export const COLUMNS = "grid grid-cols-[0.875rem_1rem_minmax(0,1fr)_4.25rem_3rem] items-center gap-x-2 px-1.5 @md:grid-cols-[0.875rem_1rem_minmax(0,1fr)_3.75rem_4.25rem_3rem] @3xl:grid-cols-[1rem_4rem_1rem_minmax(12rem,1fr)_5rem_3.5rem_4rem_4.5rem_minmax(0,1.3fr)] @3xl:gap-x-3 @3xl:px-2"
// Where each figure sits: the narrow pane puts the Node before the time.
export const PLACE = {
  time: "order-4 hidden @md:block @3xl:order-none",
  state: "order-1 @3xl:order-none",
  node: "order-2 @3xl:order-none",
  took: "order-5 whitespace-nowrap text-right @3xl:order-none",
  cost: "order-6 text-right @3xl:order-none",
  wide: "hidden @3xl:flex",
}

// The columns' headings, which stay in view as the rows scroll. Hidden from screen readers, as each cell says what it is.
export function RowHeadings({ className = "" }: { className?: string }) {
  return (
    <div aria-hidden data-row-headings className={`sticky top-0 z-10 border-b border-base-300 bg-base-100 ${className}`}>
      <div className={`${COLUMNS} py-1.5 text-xs font-medium text-base-content/50`}>
        <span />
        <span className={PLACE.time}>Time</span>
        <span className={PLACE.state} />
        <span className={PLACE.node}>Node</span>
        <span className={PLACE.took}>Took</span>
        <span className={PLACE.cost}>Cost</span>
        <span className={PLACE.wide} />
        <span className={PLACE.wide}>Exit</span>
        <span className={PLACE.wide}>Note</span>
      </div>
    </div>
  )
}

export type Figures = { at?: string; state: RowState; tookMs?: number; costUsd: number }

type RowProps = Figures & {
  // Whether the row's fold is open; left out on a row that doesn't open.
  open?: boolean
  onClick?(): void
  // The figures add up several attempts.
  total?: boolean
  name: ReactNode
  counts?: ReactNode
  port?: string
  note?: ReactNode
  // Started the Run round again, so its state is told quietly.
  quiet?: boolean
  className?: string
}

// One line of the Logs in the shared columns. A click anywhere on it folds or opens it, except on a link.
export function Row({ open, onClick, at, state, tookMs: took, costUsd, total = false, name, counts, port, note, quiet = false, className = "" }: RowProps) {
  const { Icon, className: icon } = STATE_ICON[state]

  return (
    <div data-row className={`${COLUMNS} min-h-8 rounded py-1 text-sm ${onClick ? "cursor-pointer hover:bg-base-200" : ""} ${className}`} onClick={e => { if (!(e.target as Element).closest("a")) onClick?.() }}>
      <button type="button" className={`col-span-full grid grid-cols-subgrid items-center text-left @3xl:col-span-8 ${onClick ? "cursor-pointer" : ""}`} aria-expanded={open} disabled={!onClick}>
        <Chevron open={open} />
        <span className={PLACE.time}>{at && <Time at={at} />}</span>
        <span className={PLACE.state}><Icon className={quiet ? "size-4 shrink-0 text-base-content/40" : icon} role="img" aria-label={state} /></span>
        <span className={`flex min-w-0 items-center gap-2 ${PLACE.node}`}>{name}{counts && <span className="flex gap-1.5 @3xl:hidden">{counts}</span>}</span>
        <Cell name="took" className={PLACE.took}>{took !== undefined && <>{total && <Sigma />}{duration(took)}</>}</Cell>
        <Cell name="cost" className={PLACE.cost}>{costUsd ? formatCost(costUsd) : ""}</Cell>
        <span data-cell="tries" className={`items-center gap-1.5 ${PLACE.wide}`}>{counts}</span>
        {/* "out" is the only way out most Nodes have, so it stays quiet and a branch stands out. */}
        <Cell name="exit" className={`truncate ${PLACE.wide} ${port === "out" ? "text-base-content/40" : ""}`}>{port}</Cell>
      </button>
      {/* Beside the button, not in it, so Tab reaches a link in the Note. */}
      <span data-cell="note" className={`min-w-0 items-center gap-2 ${PLACE.wide} ${state === "failed" ? "text-error" : "text-base-content/60"}`}>{note}</span>
    </div>
  )
}

export function Chevron({ open }: { open?: boolean }) {
  return <span>{open !== undefined && <ChevronRight className={`size-4 text-base-content/60 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />}</span>
}

export const Sigma = () => <span className="mr-1 text-base-content/40" title="in all">Σ</span>

// Which pass of a loop, or with times how many.
export function PassPill({ pass, times = false }: { pass: number; times?: boolean }) {
  return <span className="badge badge-sm shrink-0 gap-1 border-0 bg-base-content/15 font-semibold tabular-nums" title={times ? `${pass} passes` : `pass ${pass}`}><Repeat className="size-3" aria-hidden />{times ? `×${pass}` : pass}</span>
}

const ByChip = ({ by }: { by: string }) => <span className="badge badge-sm badge-outline badge-primary shrink-0 gap-1" title={`retried by ${by}`}><RotateCcw className="size-3" aria-hidden />{by}</span>

// Which try of its pass an attempt was: the first, the engine's retry, or a person's.
export function TryTag({ n, by }: { n: number; by?: string }) {
  if (by) return <ByChip by={by} />
  if (n === 1) return <span className="text-xs text-base-content/60">try 1</span>

  return <span className="flex items-center gap-1 text-xs text-warning"><CornerDownRight className="size-3" aria-hidden />try {n}</span>
}

export function CountTags({ passes, retries, by }: Counts) {
  return (
    <>
      {passes > 1 && <PassPill pass={passes} times />}
      {retries > 0 && <span className="flex items-center gap-0.5 font-mono text-xs text-warning" title={retries === 1 ? "1 retry" : `${retries} retries`}><CornerDownRight className="size-3" aria-hidden />{retries}</span>}
      {by && <RotateCcw className="size-3 text-primary" role="img" aria-label={`retried by ${by}`} />}
    </>
  )
}

// What an attempt's row says last: how long it waited to be retried, why it ended, and whether it sent the Run round again.
// says takes the reason's place, such as what a subflow's child Run is doing.
export function Note({ attempt, says, back = false, nodeOf }: { attempt: Pick<RowAttempt, "waitedMs" | "reason">; says?: ReactNode; back?: boolean; nodeOf?: NodeOf }) {
  return (
    <>
      {attempt.waitedMs !== undefined && <span className="flex shrink-0 items-center gap-1 text-xs text-base-content/40" title={`waited ${duration(attempt.waitedMs)} to retry`}><Hourglass className="size-3" aria-hidden />{duration(attempt.waitedMs)}</span>}
      {says}
      {says === undefined && attempt.reason && <span className="line-clamp-2 min-w-0 break-words" title={attempt.reason}><NodeText text={attempt.reason} nodeOf={nodeOf} /></span>}
      {back && <Repeat className="size-3 shrink-0 text-base-content/40" role="img" aria-label="went round again" />}
    </>
  )
}

export function NodeTitle({ node }: { node: RowLine }) {
  return <><TypeChip type={node.type} /><span className="truncate font-medium" title={node.label}>{node.label}</span></>
}

type NodeRowProps = {
  runId: string
  node: RowLine
  // The attempt the row stands for; the Node's own line when left out.
  attempt?: RowAttempt
  // What the row is called, when a row above already names the Node.
  name?: ReactNode
  // What the Note says in place of the reason.
  says?: ReactNode
  // Started the Run round again.
  back?: boolean
  now?: number
  picked: boolean
  // Any row opens, showing children full width; without it only a failed row opens, to its output.
  expandable?: boolean
  // Which row is open, when the caller decides.
  open?: boolean
  onToggle?(): void
  // Names the Node a reason opens with.
  nodeOf?: NodeOf
  className?: string
  children?: ReactNode
}

// One attempt of a Node.
export function NodeRow({ runId, node, attempt = attemptsOfLine(node).at(-1)!, name, says, back, now = Date.now(), picked, expandable = false, open: shown, onToggle, nodeOf, className = "", children }: NodeRowProps) {
  const [own, setOwn] = useState(picked)
  const open = shown ?? own
  const [full, setFull] = useState<string>()
  const [fullFailed, setFullFailed] = useState(false)
  const ref = useRef<HTMLLIElement>(null)
  const failed = attempt.state === "failed"
  // The server sends a failed Node's output once, for its last attempt.
  const output = failed && attempt.attempt === attemptsOfLine(node).at(-1)!.attempt ? node.output : undefined
  const opens = expandable || output !== undefined

  // Picked by a link, the line opens and comes into view, even when the page already showed it.
  useEffect(() => {
    if (!picked) return
    setOwn(true)
    ref.current?.scrollIntoView?.({ block: "center" })
  }, [picked])

  const highlight = !picked ? "" : failed || !expandable ? "rounded bg-error/10 outline outline-error/40" : "rounded bg-base-200 outline outline-primary/40"

  return (
    <li ref={ref} data-node={node.nodeId} data-attempt={attempt.attempt} data-highlight={picked ? "true" : undefined} className={highlight}>
      <Row
        {...(opens && { open, onClick: () => (onToggle ? onToggle() : setOwn(o => !o)) })}
        at={attempt.startedAt} state={attempt.state} tookMs={tookMs(attempt, now)} costUsd={attempt.costUsd} port={attempt.port}
        name={name ?? <><NodeTitle node={node} />{attempt.by && <ByChip by={attempt.by} />}</>}
        note={<Note attempt={attempt} says={says} back={back} nodeOf={nodeOf} />}
        className={`${isGoing(attempt) ? "bg-info/5" : ""} ${className}`}
      />
      {expandable && open && <div className="mb-2 flex flex-col gap-3 rounded-box border border-base-300 bg-base-200 p-3">{children}</div>}
      {!expandable && open && (output || full) && (
        <div className="mb-2 ml-7 rounded bg-base-200 p-2">
          <pre className="max-h-96 overflow-auto font-mono text-xs whitespace-pre-wrap">{full ?? output}</pre>
          {node.truncated && full === undefined && (
            <button type="button" aria-label="Show all" className="btn btn-xs btn-ghost mt-1" onClick={() => {
              setFullFailed(false)
              fetchNodeOutput(runId, node.nodeId).then(setFull).catch(() => setFullFailed(true))
            }}>show all</button>
          )}
          {fullFailed && <span role="alert" className="badge badge-error badge-sm ml-2">couldn't load the whole output</span>}
        </div>
      )}
    </li>
  )
}

// One figure in a row; one with nothing to say is left blank, not dashed.
function Cell({ name, className = "", children }: { name: string; className?: string; children?: ReactNode }) {
  return <span data-cell={name} title={children ? name : undefined} className={`font-mono text-xs ${className}`}>{children}</span>
}

// The Node types the Logs filter by.
export const NODE_TYPES = ["trigger", "agent", "script", "gate", "decision", "store", "human", "subflow", "end"]

export function Picker({ label, value, options, all = "all", onChange }: { label: string; value?: string; options: [string, string][]; all?: string; onChange(value: string | undefined): void }) {
  return (
    <label className="select select-sm w-auto">
      <span className="label">{label}</span>
      <select aria-label={label} value={value ?? ""} onChange={e => onChange(e.target.value || undefined)}>
        <option value="">{all}</option>
        {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
        {value && !options.some(([v]) => v === value) && <option value={value}>{value}</option>}
      </select>
    </label>
  )
}
