import { useState } from "react"
import { Check, TriangleAlert, Trash2, X } from "lucide-react"
import { NODE_TYPES, type FlowNode, type NodeType } from "@fl0/graph"
import { typeName } from "../../nodes/typeName.ts"
import { Markdown } from "../NodeLogView.tsx"
import { NodeIcon } from "../../nodes/icons.tsx"
import type { FlowResultProps } from "./types.ts"

// Complete class names, so Tailwind sees each one.
const TYPE_TEXT: Record<NodeType, string> = {
  trigger: "text-node-trigger",
  agent: "text-node-agent",
  script: "text-node-script",
  gate: "text-node-gate",
  decision: "text-node-decision",
  store: "text-node-store",
  human: "text-node-human",
  subflow: "text-node-subflow",
  end: "text-node-end",
}

// The first Node of each type stands for its type's icon, so an adapter's trigger shows the adapter.
function byType(nodes: FlowNode[]) {
  const groups = new Map<NodeType, { first: FlowNode; count: number }>()
  for (const node of nodes) {
    const group = groups.get(node.type)
    if (group) group.count++
    else groups.set(node.type, { first: node, count: 1 })
  }

  return NODE_TYPES.flatMap(type => {
    const group = groups.get(type)

    return group ? [{ type, ...group }] : []
  })
}

export function FlowResult({ flow, issues, summary, onAccept, onDiscard, decided, disabled }: FlowResultProps) {
  const [showIssues, setShowIssues] = useState(false)

  return (
    <article aria-label={`Generated Flow ${flow.name}`} className="flex flex-col gap-2 rounded-box border border-base-300 bg-base-200 p-2.5">
      <header className="flex items-center gap-2">
        <h3 className="flex-1 truncate text-sm font-semibold">{flow.name}</h3>
        {issues.length > 0 && (
          <button type="button" onClick={() => setShowIssues(!showIssues)} aria-expanded={showIssues} title="Issues left" className="badge badge-sm badge-warning badge-soft cursor-pointer gap-1 focus-visible:outline-2 focus-visible:outline-primary">
            <TriangleAlert size={10} aria-hidden />{issues.length}<span className="sr-only">{issues.length === 1 ? "issue" : "issues"}</span>
          </button>
        )}
      </header>
      <ul className="flex flex-wrap gap-1" aria-label="Nodes by type">
        {byType(flow.nodes).map(({ type, first, count }) => (
          <li key={type} title={typeName(type)} className="badge badge-sm gap-1 border-base-300 bg-base-100">
            <NodeIcon node={first} size={11} className={TYPE_TEXT[type]} />
            <span className="font-mono">{count}</span>
            <span className="sr-only">{typeName(type)}</span>
          </li>
        ))}
      </ul>
      {showIssues && (
        <ul className="flex flex-col gap-0.5 rounded-field bg-warning/10 p-2 text-xs">
          {issues.map((issue, i) => <li key={i}><code className="font-mono opacity-60">{issue.path}</code> {issue.message}</li>)}
        </ul>
      )}
      {summary && <div className="opacity-80"><Markdown text={summary} /></div>}
      {decided
        ? <span className={decided === "accepted" ? "badge badge-sm badge-success badge-soft gap-1 self-end" : "badge badge-sm badge-ghost gap-1 self-end"}>{decided === "accepted" ? <Check size={10} aria-hidden /> : <X size={10} aria-hidden />}{decided === "accepted" ? "Accepted" : "Discarded"}</span>
        : (
          <footer className="flex justify-end gap-1">
            <button type="button" onClick={onDiscard} disabled={disabled} className="btn btn-ghost btn-xs"><Trash2 size={12} aria-hidden />Discard</button>
            <button type="button" onClick={onAccept} disabled={disabled} className="btn btn-primary btn-xs"><Check size={12} aria-hidden />Accept</button>
          </footer>
        )}
    </article>
  )
}
