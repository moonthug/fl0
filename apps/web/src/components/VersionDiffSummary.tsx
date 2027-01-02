import { FileDiff, Move, ShieldCheck, StickyNote } from "lucide-react"
import { Fragment, useState } from "react"
import { keyedEdges, type FieldChange, type Flow, type FlowDiff, type FlowEdge, type FlowNode, type FlowNote } from "@fl0/graph"
import { movedNodes, summary } from "../lib/versions.ts"
import { GLYPH, STATE_BADGE } from "../lib/diffStyle.ts"
import { shown } from "./CompareCanvas.tsx"
import { nodeIn, NodeName } from "./NodeName.tsx"
import { TextDiff } from "./TextDiff.tsx"
import { typeName } from "../nodes/typeName.ts"

type Props = { diff: FlowDiff; before: Flow; after: Flow; beforeLabel: string; afterLabel: string }

const Card = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <div className="flex-1 rounded-box border border-base-300 bg-base-200 px-3 py-2">
    <div className="text-xs opacity-70">{title}</div>
    <div className="flex flex-wrap items-baseline gap-2 font-mono text-lg font-bold">{children}</div>
  </div>
)

// What changed between two versions, as counts and then a row per Node, Edge, note and field; all of it from diffFlows.
export function VersionDiffSummary({ diff, before, after, beforeLabel, afterLabel }: Props) {
  const s = summary(diff)
  const moved = movedNodes(diff).length
  const plural = (n: number, word: string) => (n ? `${n} ${word}${n === 1 ? "" : "s"}` : "")
  const movedLine = [plural(moved, "Node"), plural(s.notes.moved, "note")].filter(Boolean).join(" and ")
  const notesChanged = s.notes.added + s.notes.removed + s.notes.changed > 0

  return (
    <div className="flex flex-col gap-3">
      <div aria-label="Summary" className="flex gap-3">
        <Card title="Nodes"><span className="text-success">+{s.nodes.added}</span><span className="text-error">−{s.nodes.removed}</span><span className="text-warning">~{s.nodes.changed}</span></Card>
        <Card title="Edges"><span className="text-success">+{s.edges.added}</span><span className="text-error">−{s.edges.removed}</span></Card>
        <Card title="Prompts">
          <span>{s.prompts.changed}</span>
          <span className="text-xs font-normal opacity-70">changed ·</span>
          <span className="text-sm text-success">+{s.prompts.added}</span>
          <span className="text-sm text-error">−{s.prompts.removed}</span>
          <span className="text-xs font-normal opacity-70">lines</span>
        </Card>
        <Card title="Policy">
          {s.policy.length ? s.policy.map(p => (
            <span key={p.path} className="flex items-center gap-1 text-sm">
              {p.path} {"added" in p
                ? <><span className="text-success">+{p.added}</span><span className="text-error">−{p.removed}</span><span className="text-xs opacity-70">lines</span></>
                : <><span className="badge badge-sm badge-soft badge-error">{shown(p.before)}</span>→<span className="badge badge-sm badge-soft badge-success">{shown(p.after)}</span></>}
            </span>
          )) : <span className="text-sm font-normal opacity-50">unchanged</span>}
        </Card>
        <Card title="Notes">
          {notesChanged
            ? <><span className="text-success">+{s.notes.added}</span><span className="text-error">−{s.notes.removed}</span><span className="text-warning">~{s.notes.changed}</span></>
            : <span className="text-sm font-normal opacity-50">unchanged</span>}
        </Card>
      </div>
      <ChangeTable diff={diff} before={before} after={after} beforeLabel={beforeLabel} afterLabel={afterLabel} />
      {movedLine && <p className="flex items-center gap-2 text-xs opacity-70"><Move size={12} aria-hidden />{movedLine} moved (layout)</p>}
    </div>
  )
}

type Row = { id: string; state: "added" | "removed" | "changed"; subject: React.ReactNode; field: string; change?: FieldChange; before?: unknown; after?: unknown }

function ChangeTable({ diff, before, after, beforeLabel, afterLabel }: Props) {
  const [open, setOpen] = useState<string>()
  const named = (id: string) => <NodeName {...(nodeIn(after)(id) ?? nodeIn(before)(id) ?? { label: id })} />
  const node = (n: FlowNode) => <span className="flex items-center gap-1"><NodeName label={n.label} type={n.type} node={n} /><span className="opacity-60">{typeName(n.type)}</span></span>
  const edge = (e: FlowEdge) => <span>{named(e.from.node)} {e.from.port} → {named(e.to.node)}</span>
  const edgeByKey = keyedEdges(after)
  const note = (id: string) => <span className="flex items-center gap-1"><StickyNote size={14} aria-hidden /><b>note {id}</b></span>
  // A note's first line says what it is, as the CLI's Notes section does.
  const firstLine = (n: FlowNote) => n.text.split("\n").find(l => l.trim())?.trim() ?? ""

  const rows: Row[] = [
    ...diff.nodes.added.map((n): Row => ({ id: `n+${n.id}`, state: "added", subject: node(n), field: "—", after: n.type })),
    ...diff.nodes.removed.map((n): Row => ({ id: `n-${n.id}`, state: "removed", subject: node(n), field: "—", before: n.type })),
    ...diff.nodes.changed.flatMap(c => c.fields.map((f): Row => {
      const n = after.nodes.find(x => x.id === c.id)!
      return { id: `n~${c.id}:${f.path}`, state: "changed", subject: node(n), field: f.path, change: f }
    })),
    ...diff.edges.added.map((e): Row => ({ id: `e+${e.id}`, state: "added", subject: edge(e), field: "—" })),
    ...diff.edges.removed.map((e): Row => ({ id: `e-${e.id}`, state: "removed", subject: edge(e), field: "—" })),
    ...diff.edges.changed.flatMap(c => c.fields.map((f): Row => ({ id: `e~${c.key}:${f.path}`, state: "changed", subject: edgeByKey.get(c.key) ? edge(edgeByKey.get(c.key)!) : c.key, field: f.path, change: f }))),
    ...diff.notes.added.map((n): Row => ({ id: `t+${n.id}`, state: "added", subject: note(n.id), field: "text", after: firstLine(n) })),
    ...diff.notes.removed.map((n): Row => ({ id: `t-${n.id}`, state: "removed", subject: note(n.id), field: "text", before: firstLine(n) })),
    ...diff.notes.changed.flatMap(c => c.fields.map((f): Row => ({ id: `t~${c.id}:${f.path}`, state: "changed", subject: note(c.id), field: f.path, change: f }))),
    ...diff.policy.map((f): Row => ({ id: `p~${f.path}`, state: "changed", subject: <span className="flex items-center gap-1"><ShieldCheck size={14} aria-hidden /><b>policy</b></span>, field: f.path, change: f })),
  ]

  return (
    <div className="overflow-x-auto rounded-box border border-base-300 bg-base-200">
      <table aria-label="Change table" className="table table-sm">
        <thead><tr><th className="w-8" /><th>Node / Edge / note</th><th>Field</th><th>{beforeLabel}</th><th>{afterLabel}</th></tr></thead>
        <tbody>
          {rows.map(r => (
            <Fragment key={r.id}>
              <tr>
                <td><span className={STATE_BADGE[r.state]} aria-label={r.state}>{GLYPH[r.state]}</span></td>
                <td>{r.subject}</td>
                <td className="font-mono text-xs">{r.field}</td>
                {r.change?.kind === "text" ? (
                  <td colSpan={2} className="text-xs">
                    <TextCount change={r.change} />
                    <button type="button" className="btn btn-xs ml-2" onClick={() => setOpen(open === r.id ? undefined : r.id)} aria-expanded={open === r.id}><FileDiff size={12} aria-hidden />text diff</button>
                  </td>
                ) : (
                  <>
                    <td><Value value={r.change?.kind === "value" ? r.change.before : r.before} tone="badge-error" /></td>
                    <td><Value value={r.change?.kind === "value" ? r.change.after : r.after} tone="badge-success" /></td>
                  </>
                )}
              </tr>
              {open === r.id && r.change?.kind === "text" && <tr><td colSpan={5}><TextDiff hunks={r.change.hunks} /></td></tr>}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function TextCount({ change }: { change: Extract<FieldChange, { kind: "text" }> }) {
  const lines = change.hunks.flatMap(h => h.lines)

  return <><span className="text-success">+{lines.filter(l => l.op === "add").length}</span> <span className="text-error">−{lines.filter(l => l.op === "del").length}</span> lines</>
}

// Full class strings per tone, so Tailwind sees them whole.
const TONE = { "badge-error": "badge badge-sm badge-soft badge-error font-mono", "badge-success": "badge badge-sm badge-soft badge-success font-mono" }

const Value = ({ value, tone }: { value: unknown; tone: keyof typeof TONE }) =>
  value === undefined ? <span className="opacity-40">—</span> : <span className={TONE[tone]}>{shown(value)}</span>
