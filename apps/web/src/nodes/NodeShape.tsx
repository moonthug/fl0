import type { NodeType } from "@fl0/graph"
import { SHAPES, outline } from "./shapes.ts"

// Full class names, so Tailwind can see them.
const tone: Record<NodeType, { fill: string; line: string }> = {
  trigger: { fill: "fill-node-trigger/10", line: "stroke-node-trigger" },
  agent: { fill: "fill-node-agent/15", line: "stroke-node-agent" },
  script: { fill: "fill-node-script/15", line: "stroke-node-script" },
  gate: { fill: "fill-node-gate/15", line: "stroke-node-gate" },
  decision: { fill: "fill-node-decision/15", line: "stroke-node-decision" },
  store: { fill: "fill-node-store/15", line: "stroke-node-store" },
  human: { fill: "fill-node-human/15", line: "stroke-node-human" },
  subflow: { fill: "fill-node-subflow/10", line: "stroke-node-subflow" },
  end: { fill: "fill-node-end/10", line: "stroke-node-end" },
}

// A failed End is drawn in the error colour, so how a branch ends shows at a glance.
const FAILED = { fill: "fill-error/15", line: "stroke-error" }

type Props = { type: NodeType; width: number; height: number; stroke: number; selected?: boolean; invalid?: boolean; failed?: boolean; className?: string }

// A node type's flowchart symbol in its colour; the selection outline follows the shape, not a box around it.
export function NodeShape({ type, width, height, stroke, selected = false, invalid = false, failed = false, className = "" }: Props) {
  const { kind, dashed } = SHAPES[type]
  const { outline: path, details } = outline(kind, { width, height }, stroke)
  const colour = failed ? FAILED : tone[type]
  const line = invalid ? "stroke-error" : colour.line
  const dash = dashed ? `${stroke * 3} ${stroke * 2}` : undefined

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} overflow="visible" aria-hidden className={className}>
      {selected && <path d={path} className="fill-none stroke-primary" strokeWidth={stroke + 4} strokeLinejoin="round" />}
      <path d={path} className={`${colour.fill} ${line}`} strokeWidth={stroke} strokeDasharray={dash} strokeLinejoin="round" />
      {details.map(d => (
        <path key={d} d={d} className={`fill-none ${line}`} strokeWidth={stroke} strokeDasharray={dash} />
      ))}
    </svg>
  )
}
