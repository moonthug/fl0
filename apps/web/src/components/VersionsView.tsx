import { ArrowLeft, ArrowRight, Layers } from "lucide-react"
import { useState } from "react"
import type { Flow, FlowDiff } from "@fl0/graph"
import { rowFor } from "../lib/scorecard.ts"
import { useScorecard } from "../lib/useScorecard.ts"
import { useVersions, type Pair } from "../lib/useVersions.ts"
import { ordered, type VersionRef, type VersionRow } from "../lib/versions.ts"
import { CompareCanvas } from "./CompareCanvas.tsx"
import { nodeIn, type NodeOf } from "./NodeName.tsx"
import { OutcomesStrip } from "./OutcomesStrip.tsx"
import { VersionDiffSummary } from "./VersionDiffSummary.tsx"
import { GitFork, RotateCcw } from "lucide-react"
import { VersionsPanel, type VersionActions } from "./VersionsPanel.tsx"

const refOf = (r: VersionRow): VersionRef => ({ version: r.version, hash: r.hash })
const keyOf = (r: VersionRef) => `${r.version}:${r.hash ?? ""}`

// A picked row is compared with B when older than it, and becomes B, with the old B as A, when newer.
export function repick(pair: Pair, row: VersionRow): Pair {
  const ref = refOf(row)
  if (row.version < pair.after.version) return { ...pair, before: ref }
  if (row.version === pair.after.version && row.hash === pair.after.hash) return pair

  return { before: pair.after, after: ref }
}

// The open Flow's versions beside what changed between the two picked, as a table or on a canvas.
export function VersionsView({ flowId, actions }: { flowId: string; actions?: VersionActions }) {
  const { rows, error, graphError, pair, setPair, graphs, diff, more, loadingMore, loadMore } = useVersions(flowId)
  const [merged, setMerged] = useState(false)
  const { card, error: cardError } = useScorecard(flowId, merged)
  const [onCanvas, setOnCanvas] = useState(false)
  // The last pair drawn stays on the canvas while the next loads, so its toggles, picked Node and viewport survive a new pick.
  const [drawn, setDrawn] = useState<{ diff: FlowDiff; before: Flow; after: Flow; pair: Pair }>()
  if (graphs && diff && pair && drawn?.diff !== diff) setDrawn({ diff, before: graphs.before, after: graphs.after, pair })

  if (error) return <div className="grid flex-1 place-items-center"><p role="alert" className="text-sm text-error">Could not load the versions: {error}</p></div>
  if (!rows) return <div className="grid flex-1 place-items-center"><span className="loading loading-spinner" aria-label="Loading versions" /></div>

  const label = (ref: VersionRef) => rows.find(r => r.version === ref.version && r.hash === ref.hash)?.label ?? `v${ref.version}`
  const pick = (which: "before" | "after", key: string) => {
    const row = rows.find(r => keyOf(r) === key)
    if (row && pair) setPair(ordered({ ...pair, [which]: refOf(row) }))
  }
  const picker = (which: "before" | "after") => pair && (
    <select aria-label={which === "before" ? "Compare from" : "Compare to"} className="select select-xs w-28 font-mono" value={keyOf(pair[which])} onChange={e => pick(which, e.target.value)}>
      {rows.map(r => <option key={keyOf(r)} value={keyOf(r)} disabled={!r.comparable}>{r.label}</option>)}
    </select>
  )
  // The compare view acts on B, the version being looked at.
  const pairActions = actions && pair && pair.after.hash !== null && (
    <>
      <button type="button" className="btn btn-sm" onClick={() => actions.openAsDraft(pair.after)}><RotateCcw size={14} aria-hidden />Open as draft</button>
      <button type="button" className="btn btn-sm" onClick={() => actions.saveAsNew(pair.after)}><GitFork size={14} aria-hidden />Save as new Flow</button>
    </>
  )
  const outcome = (ref: VersionRef) => card && rowFor(card.rows, ref)
  // The newer graph's name wins for a Node in both, as the compare canvas draws it.
  // The later version names a Node both have.
  const namesIn = (flows: Flow[]): NodeOf => id => flows.map(f => nodeIn(f)(id)).findLast(Boolean)
  const strip = (p: Pair, flows: Flow[], headed = false) => card && (
    <OutcomesStrip smallSample={card.smallSample} nodeOf={namesIn(flows)} headed={headed} rows={[p.before, p.after].map(ref => ({ label: label(ref), row: outcome(ref) }))} />
  )
  const note = pair && rows.find(r => r.version === pair.after.version && r.hash === pair.after.hash)?.note

  if (onCanvas && pair && drawn) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-base-300 bg-base-200 px-4 py-2 text-sm">
          <button type="button" className="btn btn-ghost btn-xs" onClick={() => setOnCanvas(false)}><ArrowLeft size={12} aria-hidden />Versions</button>
          {picker("before")}<ArrowRight size={12} aria-hidden />{picker("after")}
          <span className="ml-auto flex gap-2">{pairActions}</span>
          {graphError
            ? <span role="alert" className="text-xs text-error">Could not load these two versions: {graphError}</span>
            : !graphs && <span className="loading loading-spinner loading-xs" aria-label="Loading the two versions" />}
        </div>
        {/* Gone with the canvas when the picked pair fails, so the old pair's outcomes aren't read as the new one's. */}
        {card && !graphError && <div className="border-b border-base-300 p-2">{strip(drawn.pair, [drawn.before, drawn.after])}</div>}
        {/* Hidden, not unmounted, when the picked pair fails, so the old pair isn't read as it and the toggles survive the next pick. */}
        <div data-compare aria-busy={!graphs} className={graphError ? "hidden" : graphs ? "flex min-h-0 flex-1" : "flex min-h-0 flex-1 opacity-50"}>
          <CompareCanvas diff={drawn.diff} before={drawn.before} after={drawn.after} beforeLabel={label(drawn.pair.before)} afterLabel={label(drawn.pair.after)}
            outcomes={card && { before: outcome(drawn.pair.before), after: outcome(drawn.pair.after), smallSample: card.smallSample }} />
        </div>
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1">
      <VersionsPanel rows={rows} before={pair?.before} after={pair?.after} onPick={row => pair && setPair(repick(pair, row))}
        merged={merged} onMerged={setMerged} {...(card && { outcome })} actions={actions} {...(more && { onMore: loadMore })} loadingMore={loadingMore} />
      <section className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
        {pair ? (
          <>
            <div className="flex items-center gap-2 text-sm">
              {picker("before")}<ArrowRight size={12} aria-hidden />{picker("after")}
              {note && <span className="truncate opacity-80">{note}</span>}
              <button type="button" className="btn btn-primary btn-sm ml-auto" disabled={!graphs} onClick={() => setOnCanvas(true)}><Layers size={14} aria-hidden />Compare on canvas</button>
              {pairActions}
            </div>
            {cardError && <p role="alert" className="text-sm text-error">Could not load how Runs ended: {cardError}</p>}
            {strip(pair, graphs ? [graphs.before, graphs.after] : [], true)}
            {graphError
              ? <p role="alert" className="text-sm text-error">Could not load these two versions: {graphError}</p>
              : graphs && diff
              ? <VersionDiffSummary diff={diff} before={graphs.before} after={graphs.after} beforeLabel={label(pair.before)} afterLabel={label(pair.after)} />
              : <span className="loading loading-spinner self-center" aria-label="Loading the two versions" />}
          </>
        ) : <p className="text-sm opacity-60">Only one version so far: nothing to compare.</p>}
      </section>
    </div>
  )
}
