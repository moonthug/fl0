import type { NodeType } from "@fl0/graph"
import { SHAPES, outline, type ShapeKind } from "./shapes.ts"

// Full class names, so Tailwind can see them: the type's hue as a 6% tint over the body and an 85% line.
const tone: Record<NodeType, { fill: string; line: string }> = {
  trigger: { fill: "fill-node-trigger/6", line: "stroke-node-trigger/85" },
  agent: { fill: "fill-node-agent/6", line: "stroke-node-agent/85" },
  script: { fill: "fill-node-script/6", line: "stroke-node-script/85" },
  gate: { fill: "fill-node-gate/6", line: "stroke-node-gate/85" },
  decision: { fill: "fill-node-decision/6", line: "stroke-node-decision/85" },
  store: { fill: "fill-node-store/6", line: "stroke-node-store/85" },
  human: { fill: "fill-node-human/6", line: "stroke-node-human/85" },
  subflow: { fill: "fill-node-subflow/6", line: "stroke-node-subflow/85" },
  end: { fill: "fill-node-end/6", line: "stroke-node-end/85" },
}

// Only a Node on the canvas is ever selected, so the ring reads its token.
const RING = "fill-none stroke-[color:var(--select-ring)]"
// The palette draws these outside .react-flow, where the canvas's tokens aren't set, so each restates its token from app.css.
// --node-fill
const BODY = "fill-[#1a1a1f]"
// --state-fail
const FAIL_LINE = "stroke-[#ff6b4e]"
// A failed Node, or a failed End, is drawn in the failure colour at 2px, so a failure shows at a glance.
const FAILED = { fill: "fill-[#ff6b4e]/13", line: FAIL_LINE }

// The shadow that lifts a Node's body off the canvas.
const LIFT = { filter: "drop-shadow(0 3px 5px rgb(0 0 0 / .55))" }
// A selected Node's ring is 2.25px wide and sits 3px clear of the Node's line, whatever the line's weight.
const RING_GAP = 3
const RING_WIDTH = 2.25
const FAILED_STROKE = 2
// A running Node's own line dashes and marches; app.css moves it and stills it under reduced motion.
const MARCH = { dash: { strokeDasharray: "7 4" }, className: "run-march" }

// `kind` is for a Node not drawn as its type's own symbol, as a switch.
type Props = { type: NodeType; kind?: ShapeKind; width: number; height: number; stroke: number; radius?: number; selected?: boolean; invalid?: boolean; failed?: boolean; running?: boolean; className?: string }

// A node type's flowchart symbol in its colour; the selection ring follows the shape, not a box around it.
export function NodeShape({ type, kind = SHAPES[type].kind, width, height, stroke, radius = 0, selected = false, invalid = false, failed = false, running = false, className = "" }: Props) {
  const { outline: path, details } = outline(kind, { width, height }, stroke, radius)
  const colour = failed ? FAILED : tone[type]
  const line = [invalid ? FAIL_LINE : colour.line, running && MARCH.className].filter(Boolean).join(" ")
  // An End stays heavier than 2px when it fails, so it still differs from a trigger.
  const lineWidth = failed ? Math.max(stroke, FAILED_STROKE) : stroke
  const dash = running ? MARCH.dash : {}
  // A stroke straddles the path, so the ring is a wide line with a narrower one in the canvas colour over it.
  const gap = stroke + 2 * RING_GAP

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} overflow="visible" aria-hidden data-type={type} className={`node-shape ${className}`}>
      {selected && <path d={path} className={`node-ring ${RING}`} strokeWidth={gap + 2 * RING_WIDTH} strokeLinejoin="round" />}
      {selected && <path d={path} className="node-ring-gap fill-none stroke-base-100" strokeWidth={gap} strokeLinejoin="round" />}
      <path d={path} className={BODY} style={LIFT} />
      <path d={path} className={`node-line ${colour.fill} ${line}`} strokeWidth={lineWidth} {...dash} strokeLinejoin="round" />
      {details.map(d => (
        <path key={d} d={d} className={`node-line fill-none ${line}`} strokeWidth={lineWidth} {...dash} />
      ))}
    </svg>
  )
}
