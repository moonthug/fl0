import { useState, type ReactNode } from "react"
import { useClock } from "../lib/duration.ts"
import { formatCost } from "../lib/logs.ts"
import { attemptsOfLine, countsOf, isGoing, lastStarted, sectionsOf, stateOf, totalOf, type NodeAttempts, type Pass, type RowAttempt, type RowLine, type Section } from "../lib/rounds.ts"
import { typeName } from "../nodes/typeName.ts"
import { Chevron, COLUMNS, CountTags, duration, NodeRow, NodeTitle, Note, PassPill, PLACE, Row, Sigma, STATE_ICON, Time, TryTag } from "./LogRows.tsx"
import type { NodeOf } from "./NodeName.tsx"
import { TypeChip } from "./TypeChip.tsx"

// A Node's row; without an attempt, its latest.
export type RowRef = { nodeId: string; attempt?: number }

type Props = {
  runId: string
  nodes: RowLine[]
  nodeOf?: NodeOf
  // The row a link, the canvas or the live Run points at, highlighted and brought into view.
  picked?: RowRef
  // Changes when a row is picked afresh, so what hides it unfolds even if it was folded by hand.
  reveal?: unknown
  // The row that is open, when the caller decides; without it a failed row opens by itself to its output.
  open?: RowRef
  onToggle?(at: RowRef, open: boolean): void
  // What an attempt's Note says in place of its reason; undefined leaves the reason.
  saysOf?(node: RowLine, attempt: RowAttempt): ReactNode
  // What an open row shows; last says it is the Node's latest attempt.
  children?(node: RowLine, attempt: RowAttempt, last: boolean): ReactNode
}

// How many Nodes' totals a loop's heading names before the rest wait behind a count.
const TOTALS_SHOWN = 3

const passKey = (loop: number, pass: number) => `pass:${loop}:${pass}`
const nodeKey = (nodeId: string, pass?: number) => `node:${nodeId}:${pass ?? ""}`
const isAt = (ref: RowRef | undefined, { node }: NodeAttempts, a: RowAttempt) => ref?.nodeId === node.nodeId && a.attempt === (ref.attempt ?? attemptsOfLine(node).at(-1)!.attempt)

// One Run's rows in the order they ran (design log-attempts, B · By round): a retried Node folds its tries away, and a loop is a box of passes.
// The last pass is open and earlier ones folded, until folded or opened by hand.
export function RunRows({ runId, nodes, nodeOf, picked, reveal, open, onToggle, saysOf, children }: Props) {
  const sections = sectionsOf(nodes)
  const now = useClock(nodes.some(n => attemptsOfLine(n).some(isGoing)))
  // What was folded or opened by hand, by key; the rest follows the Run.
  const [folds, setFolds] = useState<Record<string, boolean>>({})
  // The Node lit in every pass of its loop.
  const [spot, setSpot] = useState<string>()

  const [revealed, setRevealed] = useState(reveal)
  if (revealed !== reveal) {
    setRevealed(reveal)
    setFolds(f => Object.fromEntries(Object.entries(f).filter(([, shown]) => shown)))
  }

  const holds = (n: NodeAttempts) => n.attempts.some(a => isAt(open, n, a) || isAt(picked, n, a))
  const toggle = (key: string, shown: boolean) => setFolds(f => ({ ...f, [key]: !shown }))

  const attemptRow = (n: NodeAttempts, a: RowAttempt, { name, inset = "", back }: { name?: ReactNode; inset?: string; back?: boolean }) => (
    <NodeRow
      key={`${n.node.nodeId}:${a.attempt}`} runId={runId} node={n.node} attempt={a} name={name !== undefined ? <span className={`flex items-center gap-2 ${inset}`}>{name}</span> : inset ? <span className={`flex min-w-0 items-center gap-2 ${inset}`}><NodeTitle node={n.node} />{a.by && <TryTag n={1} by={a.by} />}</span> : undefined}
      says={saysOf?.(n.node, a)} back={back} now={now} nodeOf={nodeOf} picked={isAt(picked, n, a)} className={spot && n.node.loop !== undefined && spot !== n.node.nodeId ? "opacity-30" : ""}
      {...(children && { expandable: true, open: isAt(open, n, a), onToggle: () => onToggle?.({ nodeId: n.node.nodeId, attempt: a.attempt }, !isAt(open, n, a)) })}
    >
      {children && isAt(open, n, a) && children(n.node, a, isAt({ nodeId: n.node.nodeId }, n, a))}
    </NodeRow>
  )

  // A Node's row, or when it ran more than once its total with each try folded under it.
  const nodeRows = (n: NodeAttempts, pass?: number, back?: RowAttempt) => {
    const inset = pass === undefined ? "" : "pl-3 @3xl:pl-6"
    const only = n.attempts.length === 1 ? n.attempts[0]! : undefined
    if (only) return attemptRow(n, only, { inset, back: back === only })

    const key = nodeKey(n.node.nodeId, pass)
    const shown = folds[key] ?? (holds(n) || (spot !== undefined && spot === n.node.nodeId))
    const last = n.attempts.at(-1)!
    const counts = countsOf(n.attempts)

    return (
      <li key={n.node.nodeId} data-node={n.node.nodeId} data-fold>
        <Row
          open={shown} onClick={() => toggle(key, shown)} at={n.attempts[0]!.startedAt} state={last.state} total {...totalOf(n.attempts, now)} port={last.port}
          name={<span className={`flex min-w-0 items-center gap-2 ${inset}`}><NodeTitle node={n.node} /></span>} counts={<CountTags {...counts} />}
          note={<Note attempt={{ reason: last.reason }} says={shown ? undefined : saysOf?.(n.node, last)} back={back === last} nodeOf={nodeOf} />}
          className={spot && n.node.loop !== undefined && spot !== n.node.nodeId ? "opacity-30" : isGoing(last) && !shown ? "bg-info/5" : ""}
        />
        {shown && (
          <ul>
            {n.attempts.map((a, i) => {
              // Tries count afresh in each pass.
              const n1 = n.attempts.slice(0, i).filter(b => b.pass === a.pass).length + 1
              const tagged = counts.passes > 1

              return attemptRow(n, a, { inset: pass === undefined ? "pl-7" : "pl-8 @3xl:pl-13", back: back === a, name: <>{tagged && <PassPill pass={a.pass ?? 1} />}{(!tagged || n1 > 1 || a.by) && <TryTag n={n1} by={a.by} />}</> })
            })}
          </ul>
        )}
      </li>
    )
  }

  const passRow = (loop: number, { pass, rows }: Pass, last: boolean) => {
    const key = passKey(loop, pass)
    const shown = passShown(loop, { pass, rows }, last)
    const ended = lastStarted(rows)
    const state = stateOf(rows)
    const back = !last && state === "finished"
    const attempts = rows.flatMap(r => r.attempts)
    const { retries, by } = countsOfRows(rows)

    return (
      <li key={pass} data-pass={pass} className="bg-base-content/2">
        <Row
          open={shown} onClick={() => toggle(key, shown)} at={rows[0]!.attempts[0]!.startedAt} state={state} quiet={back} total {...totalOf(attempts, now)}
          name={<><PassPill pass={pass} />{!shown && <span className="hidden min-w-0 gap-1 overflow-hidden @3xl:flex">{rows.map(r => <TypeChip key={r.node.nodeId} type={r.node.type} size="xs" />)}</span>}</>}
          counts={<CountTags passes={1} retries={retries} by={by} />} note={!isGoing(ended) && <Note attempt={{ reason: ended.reason }} back={back} nodeOf={nodeOf} />}
          className={last && !shown && isGoing(ended) ? "bg-info/5" : ""}
        />
        {shown && <ul className="divide-y divide-base-300/60 border-t border-base-300/60">{rows.map(r => nodeRows(r, pass, last ? undefined : ended))}</ul>}
      </li>
    )
  }

  const passShown = (loop: number, { pass, rows }: Pass, last: boolean) => folds[passKey(loop, pass)] ?? (last || spotIn(rows) || rows.some(holds))
  const spotIn = (rows: NodeAttempts[]) => spot !== undefined && rows.some(r => r.node.nodeId === spot)

  const loopBox = ({ loop, nodes: inLoop, passes }: Extract<Section, { kind: "loop" }>) => {
    const anyShown = passes.some((p, i) => passShown(loop, p, i === passes.length - 1))

    return (
      <li key={`loop:${loop}`} data-loop={loop} className="my-1.5 overflow-hidden rounded-box border border-base-300">
        <LoopHeading
          nodes={inLoop} passes={passes} now={now} open={anyShown} spot={spot} onSpot={id => setSpot(s => (s === id ? undefined : id))}
          onToggle={() => setFolds(f => ({ ...f, ...Object.fromEntries(passes.map(p => [passKey(loop, p.pass), !anyShown])) }))}
        />
        <ul className="divide-y divide-base-300/60">{passes.map((p, i) => passRow(loop, p, i === passes.length - 1))}</ul>
      </li>
    )
  }

  return <ul className="divide-y divide-base-300/60">{sections.map(s => (s.kind === "loop" ? loopBox(s) : nodeRows(s)))}</ul>
}

const countsOfRows = (rows: NodeAttempts[]) => {
  const all = rows.map(r => countsOf(r.attempts))
  const by = all.findLast(c => c.by)?.by

  return { retries: all.reduce((sum, c) => sum + c.retries, 0), ...(by && { by }) }
}

// A loop's totals over every pass, and each Node's, whose button lights its rows.
function LoopHeading({ nodes, passes, now, open, spot, onSpot, onToggle }: { nodes: NodeAttempts[]; passes: Pass[]; now: number; open: boolean; spot?: string; onSpot(nodeId: string): void; onToggle(): void }) {
  const [every, setEvery] = useState(false)
  const state = stateOf(passes.at(-1)!.rows)
  const { Icon, className } = STATE_ICON[state]
  const all = totalOf(nodes.flatMap(n => n.attempts), now)
  const startedAt = passes[0]!.rows[0]!.attempts[0]!.startedAt

  const totals = nodes.map(n => ({ node: n.node, ...totalOf(n.attempts, now) }))
  // The longest Nodes, in the order they ran; the one that is lit never hides.
  const longest = new Set([...totals].sort((a, b) => b.tookMs - a.tookMs).slice(0, TOTALS_SHOWN).map(t => t.node.nodeId))
  const shown = every ? totals : totals.filter(t => longest.has(t.node.nodeId) || t.node.nodeId === spot)
  const more = totals.length - shown.length

  return (
    <div className={`${COLUMNS} relative min-h-9 border-b border-base-300 bg-base-200 py-1.5 text-sm`}>
      {/* Covers the whole heading, under the totals, which are buttons too. */}
      <button type="button" className="cursor-pointer after:absolute after:inset-0" aria-expanded={open} aria-label={open ? "Fold every pass" : "Open every pass"} onClick={onToggle}><Chevron open={open} /></button>
      <span className={PLACE.time}>{startedAt && <Time at={startedAt} />}</span>
      <span className={PLACE.state}><Icon className={className} role="img" aria-label={state} /></span>
      <span className={`flex ${PLACE.node}`}><PassPill pass={passes.length} times /></span>
      <span className={`font-mono text-xs ${PLACE.took}`}><Sigma />{duration(all.tookMs)}</span>
      <span className={`font-mono text-xs ${PLACE.cost}`}>{all.costUsd ? formatCost(all.costUsd) : ""}</span>
      <div role="group" aria-label="Totals by Node" className="relative order-7 col-span-full flex flex-wrap gap-1 pt-1.5 pl-5 @3xl:order-none @3xl:col-span-3 @3xl:justify-end @3xl:pt-0 @3xl:pl-0">
        {shown.map(({ node, tookMs, costUsd }) => (
          <button key={node.nodeId} type="button" data-total={node.nodeId} aria-pressed={spot === node.nodeId} title={`${node.label} (${typeName(node.type)}): every pass`} className={`btn btn-xs gap-1 px-1 font-mono font-normal ${spot === node.nodeId ? "border-primary bg-primary/15" : ""}`} onClick={() => onSpot(node.nodeId)}>
            <TypeChip type={node.type} size="xs" />Σ {duration(tookMs)}{costUsd > 0 && <span className="opacity-60">{formatCost(costUsd)}</span>}
          </button>
        ))}
        {(more > 0 || every) && totals.length > TOTALS_SHOWN && <button type="button" className="btn btn-ghost btn-xs px-1" aria-label={every ? "Show fewer totals" : `Show ${more} more totals`} onClick={() => setEvery(e => !e)}>{every ? "−" : `+${more}`}</button>}
      </div>
    </div>
  )
}
