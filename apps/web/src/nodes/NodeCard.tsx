import { Handle, Position, type NodeProps } from "@xyflow/react"
import type { NodeType } from "@fl0/graph"
import type { CanvasNode } from "../lib/toFlow.ts"

// Full class names, so Tailwind can see them.
const tone: Record<NodeType, string> = {
  trigger: "border-node-trigger bg-node-trigger/10 rounded-full",
  agent: "border-node-agent bg-node-agent/15",
  script: "border-node-script bg-node-script/15 rounded-sm",
  gate: "border-node-gate bg-node-gate/15",
  decision: "border-node-decision bg-node-decision/15",
  store: "border-node-store bg-node-store/15",
  human: "border-node-human bg-node-human/15 border-dashed rounded-full",
  subflow: "border-node-subflow bg-node-subflow/10 border-dashed",
}

export function NodeCard({ data: { node }, selected }: NodeProps<CanvasNode>) {
  const skills = node.type === "agent" ? node.skills : []

  return (
    <div className={`card card-sm w-48 border-2 ${tone[node.type]} ${selected ? "ring-2 ring-primary" : ""}`}>
      <Handle type="target" position={Position.Left} />

      <div className="card-body items-center gap-1 text-center">
        <span className="text-xs opacity-60">{node.type}</span>
        <h3 className="card-title text-sm">{node.label}</h3>
        {skills.length > 0 && (
          <div className="flex flex-wrap justify-center gap-1">
            {skills.map(s => <span key={s} className="badge badge-xs badge-outline badge-primary">{s}</span>)}
          </div>
        )}
      </div>

      <Handle type="source" position={Position.Right} />
      <Handle id="loop-out" type="source" position={Position.Bottom} />
      <Handle id="loop-in" type="target" position={Position.Bottom} />
    </div>
  )
}
