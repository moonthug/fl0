import { CircleCheck, CircleDot, CircleUser, CircleX, Loader, Minus, type LucideIcon } from "lucide-react"
import { useEffect, useRef, useState, type ReactNode } from "react"
import { fetchNodeOutput, formatCost, type NodeLine } from "../lib/logs.ts"
import { formatDuration } from "../lib/duration.ts"
import { NodeText, type NodeOf } from "./NodeName.tsx"
import { TypeChip } from "./TypeChip.tsx"

// The rows the Logs page draws, shared with a Run's Logs tab.

// A row is a Node the Run reached, or one it didn't that the page was asked to show.
export type RowLine = Omit<NodeLine, "state"> & { state: NodeLine["state"] | "unreached" }

export const STATE_ICON: Record<RowLine["state"], { Icon: LucideIcon; className: string }> = {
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
  return <time className="pointer-events-none w-[4.5rem] shrink-0 font-mono text-xs text-base-content/60" dateTime={new Date(at).toISOString()}>{clock(at)}</time>
}

// Every row and the headings above them share these columns, so they line up across Runs too: time, state, Node, took, cost, tries, exit, note.
const COLUMNS = "grid grid-cols-[4.5rem_1rem_minmax(11rem,1fr)_4.5rem_4.5rem_3rem_7.5rem_minmax(0,1.5fr)] items-center gap-x-3 px-2"

// The columns' headings, which stay in view as the rows scroll. Hidden from screen readers, as each cell says what it is.
export function RowHeadings({ className = "" }: { className?: string }) {
  return (
    <div aria-hidden data-row-headings className={`sticky top-0 z-10 border-b border-base-300 bg-base-100 ${className}`}>
      <div className={`${COLUMNS} py-1.5 text-xs font-medium text-base-content/50`}>
        <span>Time</span>
        <span />
        <span>Node</span>
        <span className="text-right">Took</span>
        <span className="text-right">Cost</span>
        <span className="text-right">Tries</span>
        <span className="pl-2">Exit</span>
        <span>Note</span>
      </div>
    </div>
  )
}

type NodeRowProps = {
  runId: string
  node: RowLine
  picked: boolean
  // Any row opens, showing children full width; without it only a failed row opens, to its output.
  expandable?: boolean
  // Which row is open, when the caller decides.
  open?: boolean
  onToggle?(): void
  // Names the Node a reason opens with.
  nodeOf?: NodeOf
  // What the Note column says in place of the reason, such as a subflow's child Run at work.
  note?: ReactNode
  children?: ReactNode
}

export function NodeRow({ runId, node, picked, expandable = false, open: shown, onToggle, nodeOf, note, children }: NodeRowProps) {
  const [own, setOwn] = useState(picked)
  const open = shown ?? own
  const [full, setFull] = useState<string>()
  const [fullFailed, setFullFailed] = useState(false)
  const ref = useRef<HTMLLIElement>(null)
  const { Icon, className } = STATE_ICON[node.state]
  const failed = node.state === "failed"
  const opens = expandable || failed

  // Picked by a link, the line opens and comes into view, even when the page already showed it.
  useEffect(() => {
    if (!picked) return
    setOwn(true)
    ref.current?.scrollIntoView?.({ block: "center" })
  }, [picked])

  const highlight = !picked ? "" : failed || !expandable ? "rounded bg-error/10 outline outline-error/40" : "rounded bg-base-200 outline outline-primary/40"

  return (
    <li ref={ref} data-node={node.nodeId} data-highlight={picked ? "true" : undefined} className={highlight}>
      {/* The button stretches behind the cells, so a link in the Note is its sibling, which Tab reaches and a screen reader reads on its own. */}
      <span className={`${COLUMNS} relative rounded py-1.5 text-left text-sm ${opens ? "hover:bg-base-200" : ""}`}>
        <button type="button" className={`absolute inset-0 rounded ${opens ? "cursor-pointer" : ""}`} onClick={() => opens && (onToggle ? onToggle() : setOwn(o => !o))} aria-expanded={opens ? open : undefined} aria-label={`${node.label}, ${node.state}`} disabled={!opens} />
        {node.startedAt ? <Time at={node.startedAt} /> : <span />}
        <Icon className={`pointer-events-none ${className}`} role="img" aria-label={node.state} />
        <span className="pointer-events-none flex min-w-0 items-center gap-2">
          <TypeChip type={node.type} />
          <span className="truncate font-medium" title={node.label}>{node.label}</span>
        </span>
        <Cell name="took" className="text-right">{duration(node.durationMs)}</Cell>
        <Cell name="cost" className="text-right">{node.costUsd ? formatCost(node.costUsd) : ""}</Cell>
        <Cell name="tries" className="text-right text-warning">{node.attempts > 1 ? `×${node.attempts}` : ""}</Cell>
        {/* "out" is the only way out most Nodes have, so it stays quiet and a branch stands out. */}
        <Cell name="exit" className={`truncate pl-2 ${node.port === "out" ? "text-base-content/40" : ""}`}>{node.port}</Cell>
        {/* Clicks fall through to the button, but a link in the Note takes its own. */}
        <span className={`pointer-events-none relative min-w-0 [&_a]:pointer-events-auto ${failed ? "text-error" : "text-base-content/60"}`}>{note ?? (node.reason && <NodeText text={node.reason} nodeOf={nodeOf} />)}</span>
      </span>
      {expandable && open && <div className="mb-2 flex flex-col gap-3 rounded-box border border-base-300 bg-base-200 p-3">{children}</div>}
      {!expandable && failed && open && (node.output || full) && (
        <div className="mb-2 ml-7 rounded bg-base-200 p-2">
          <pre className="max-h-96 overflow-auto font-mono text-xs whitespace-pre-wrap">{full ?? node.output}</pre>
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
  return <span data-cell={name} title={children ? name : undefined} className={`pointer-events-none font-mono text-xs ${className}`}>{children}</span>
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
