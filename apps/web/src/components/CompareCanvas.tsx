import { ReactFlowProvider, type Viewport } from "@xyflow/react"
import { Columns2, Layers, Move, X } from "lucide-react"
import { useCallback, useMemo, useState } from "react"
import type { FieldChange, Flow, FlowDiff } from "@fl0/graph"
import { useCatalog } from "../lib/catalog.ts"
import type { ScorecardRow } from "../lib/api.ts"
import { GLYPH, STATE_BADGE } from "../lib/diffStyle.ts"
import { EVIDENCE, endedAt } from "../lib/scorecard.ts"
import { compareView, diffStates, sideStates, type DiffState, type DiffStates } from "../lib/versions.ts"
import { NodeIcon } from "../nodes/icons.tsx"
import { ReadOnlyCanvas, type CanvasView } from "./ReadOnlyCanvas.tsx"
import { TextDiff } from "./TextDiff.tsx"

// Full class strings per state, so Tailwind sees them whole.
const EDGE: Record<DiffState, string> = {
  added: "[--xy-edge-stroke:var(--color-success)]",
  changed: "[--xy-edge-stroke:var(--color-warning)]",
  removed: "[--xy-edge-stroke:var(--color-error)] [&_path]:[stroke-dasharray:6_4] opacity-60",
}
// An Edge's glyph sits in its label, drawn in SVG, so its colour is a fill per state rather than a class.
const EDGE_LABEL: Record<DiffState, { fill: string; bg: string }> = {
  added: { fill: "var(--color-success)", bg: "color-mix(in oklab, var(--color-success) 18%, var(--color-base-100))" },
  changed: { fill: "var(--color-warning)", bg: "color-mix(in oklab, var(--color-warning) 18%, var(--color-base-100))" },
  removed: { fill: "var(--color-error)", bg: "color-mix(in oklab, var(--color-error) 18%, var(--color-base-100))" },
}
const NODE: Record<DiffState, string> = { added: "", changed: "", removed: "opacity-60 pointer-events-none" }
// What went sits beneath the newer version and takes no clicks, as its old place is often reused.
const BENEATH = { zIndex: -1, selectable: false, focusable: false } as const

// Lays each Node's and Edge's state over the drawn Flow.
export const marked = (states: DiffStates) => (view: CanvasView): CanvasView => ({
  nodes: view.nodes.map(n => {
    const state = n.type === "step" ? states.nodes[n.id] : undefined
    return state && n.type === "step" ? { ...n, className: NODE[state], data: { ...n.data, diff: state }, ...(state === "removed" && BENEATH) } : n
  }),
  edges: view.edges.map(e => {
    const state = states.edges[e.id]
    if (!state) return e
    const { fill, bg } = EDGE_LABEL[state]
    const label = typeof e.label === "string" && e.label ? `${GLYPH[state]} ${e.label}` : GLYPH[state]

    return { ...e, className: EDGE[state], label, labelStyle: { fill, fontWeight: 700 }, labelShowBg: true, labelBgStyle: { fill: bg }, labelBgPadding: [4, 2] as [number, number], labelBgBorderRadius: 8, ...(state === "removed" && BENEATH) }
  }),
})

// The two versions' scorecard rows, so a picked Node says how often Runs ended at it.
export type Outcomes = { before?: ScorecardRow; after?: ScorecardRow; smallSample: number }

type Props = { diff: FlowDiff; before: Flow; after: Flow; beforeLabel: string; afterLabel: string; outcomes?: Outcomes }

// Two versions of a Flow on read-only canvases: the newer with what changed marked, or both side by side.
export function CompareCanvas({ diff, before, after, beforeLabel, afterLabel, outcomes }: Props) {
  const [layout, setLayout] = useState(false)
  const [side, setSide] = useState(false)
  const [picked, setPicked] = useState<string>()
  const [viewport, setViewport] = useState<Viewport>()
  const states = useMemo(() => diffStates(diff, layout, after), [diff, layout, after])
  const merged = useMemo(() => compareView(diff, after), [diff, after])
  const overlay = useMemo(() => marked(states), [states])
  const sides = useMemo(() => sideStates(diff, layout, before, after), [diff, layout, before, after])
  const left = useMemo(() => marked(sides.left), [sides])
  const right = useMemo(() => marked(sides.right), [sides])
  const onViewport = useCallback((v: Viewport) => setViewport(v), [])

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-base-300 bg-base-200 px-4 py-2">
        <div role="group" aria-label="View" className="join">
          <button type="button" aria-label="Overlay" aria-pressed={!side} className={side ? "join-item btn btn-xs btn-ghost" : "join-item btn btn-xs btn-soft btn-primary"} onClick={() => setSide(false)}><Layers size={12} />Overlay</button>
          <button type="button" aria-label="Side by side" aria-pressed={side} className={side ? "join-item btn btn-xs btn-soft btn-primary" : "join-item btn btn-xs btn-ghost"} onClick={() => setSide(true)}><Columns2 size={12} />Side by side</button>
        </div>
        <label className="label gap-2 text-xs" title="Show Nodes and Edges that only moved">
          <Move size={12} aria-hidden />
          <input type="checkbox" className="toggle toggle-xs" aria-label="Layout changes" checked={layout} onChange={e => setLayout(e.target.checked)} />
          layout changes
        </label>
      </div>
      <div className="flex min-h-0 flex-1">
        {side ? (
          <>
            <Pane label={beforeLabel}><ReadOnlyCanvas flow={before} decorate={left} picked={picked} onPick={setPicked} viewport={viewport} onViewport={onViewport} /></Pane>
            <Pane label={afterLabel}><ReadOnlyCanvas flow={after} decorate={right} picked={picked} onPick={setPicked} viewport={viewport} onViewport={onViewport} /></Pane>
          </>
        ) : (
          <Pane><ReadOnlyCanvas flow={merged} decorate={overlay} picked={picked} onPick={setPicked} /></Pane>
        )}
        {picked && <NodeChanges key={picked} flow={merged} nodeId={picked} state={states.nodes[picked]} fields={diff.nodes.changed.find(c => c.id === picked)?.fields ?? []} onClose={() => setPicked(undefined)}
          ended={outcomes && [{ label: beforeLabel, row: outcomes.before }, { label: afterLabel, row: outcomes.after }]} />}
      </div>
    </div>
  )
}

// Each canvas has its own store, so two can be drawn at once.
function Pane({ label, children }: { label?: string; children: React.ReactNode }) {
  return (
    <div className="run-canvas relative min-w-0 flex-1 border-r border-base-300 last:border-r-0">
      <ReactFlowProvider>{children}</ReactFlowProvider>
      {label && <span className="badge badge-primary badge-sm pointer-events-none absolute top-3 left-3 z-10">{label}</span>}
    </div>
  )
}

export const shown = (v: unknown) => (v === undefined ? "—" : typeof v === "string" ? v : JSON.stringify(v))

export function FieldChanges({ fields }: { fields: FieldChange[] }) {
  return (
    <ul className="flex flex-col gap-3">
      {fields.map(f => (
        <li key={f.path} className="flex flex-col gap-1">
          <code className="text-xs opacity-70">{f.path}</code>
          {f.kind === "value"
            ? <span className="flex flex-wrap items-center gap-1 font-mono text-xs"><span className="badge badge-sm badge-soft badge-error">{shown(f.before)}</span>→<span className="badge badge-sm badge-soft badge-success">{shown(f.after)}</span></span>
            : <TextDiff hunks={f.hunks} />}
        </li>
      ))}
    </ul>
  )
}

type ChangesProps = { flow: Flow; nodeId: string; state?: DiffState; fields: FieldChange[]; onClose(): void; ended?: { label: string; row?: ScorecardRow }[] }

// What changed on the picked Node, field by field.
function NodeChanges({ flow, nodeId, state, fields, onClose, ended }: ChangesProps) {
  const catalog = useCatalog()
  const node = flow.nodes.find(n => n.id === nodeId)

  return (
    <aside className="flex w-[28rem] shrink-0 flex-col border-l border-base-300 bg-base-200" aria-label="Changes">
      <div className="flex items-center gap-2 p-4 pb-2">
        {node && <NodeIcon node={node} catalog={catalog} className="shrink-0" />}
        <h2 className="min-w-0 flex-1 truncate font-bold">{node?.label || nodeId}</h2>
        {state && <span className={STATE_BADGE[state]}>{GLYPH[state]} {state === "changed" ? `${fields.length} ${fields.length === 1 ? "field" : "fields"}` : state}</span>}
        <button type="button" className="btn btn-ghost btn-sm btn-square" onClick={onClose} aria-label="Close"><X size={16} /></button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4 pt-2">
        {fields.length ? <FieldChanges fields={fields} /> : <p className="text-sm opacity-50">{state ? "" : "unchanged"}</p>}
        {ended && (
          <section aria-label="Runs that ended here" className="mt-4 border-t border-base-300 pt-3" title={EVIDENCE}>
            <h3 className="mb-1 text-xs font-semibold uppercase opacity-60">Runs that ended here</h3>
            <ul className="flex flex-col gap-0.5 font-mono text-sm">
              {ended.map(({ label, row }) => <li key={label}>{label}: {row ? `${endedAt(row, nodeId)} of ${row.runs}` : "no Runs"}</li>)}
            </ul>
          </section>
        )}
      </div>
    </aside>
  )
}
