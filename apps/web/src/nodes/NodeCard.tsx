import type { CSSProperties } from "react"
import { Handle, Position, useNodeConnections, type NodeProps } from "@xyflow/react"
import { PORTS, type FlowNode, type NodeType, type Port } from "@fl0/graph"
import { handleClass, NO_TOP, usedPorts } from "../lib/ports.ts"
import type { NodeRunState } from "../lib/runOverlay.ts"
import type { StepNode } from "../lib/toFlow.ts"
import { useCatalog } from "../lib/catalog.ts"
import { NodeChip } from "./icons.tsx"
import { NodeShape } from "./NodeShape.tsx"
import { CORNER, SHAPES, SIZE, face, sideInset } from "./shapes.ts"
import { subtitle } from "./subtitle.ts"

const STROKE = 1.5
// An End's line is twice as heavy, so it and a trigger, the same pill, differ without colour.
const END_STROKE = 3
// A quarter of the way in from a corner, the diamond's lower edge is three quarters of the way down.
const LOOP_OUT_ON_DIAMOND = { left: "25%", top: "75%", bottom: "auto", transform: "translate(-50%, -50%)" }
const LOOP_IN_ON_DIAMOND = { ...LOOP_OUT_ON_DIAMOND, left: "75%" }

// The type word's hue, as full class strings, so Tailwind sees them whole.
const TYPE_WORD: Record<NodeType, string> = {
  trigger: "text-[11px] leading-[14px] font-medium text-node-trigger",
  agent: "text-[11px] leading-[14px] font-medium text-node-agent",
  script: "text-[11px] leading-[14px] font-medium text-node-script",
  gate: "text-[11px] leading-[14px] font-medium text-node-gate",
  decision: "text-[11px] leading-[14px] font-medium text-node-decision",
  store: "text-[11px] leading-[14px] font-medium text-node-store",
  human: "text-[11px] leading-[14px] font-medium text-node-human",
  subflow: "text-[11px] leading-[14px] font-medium text-node-subflow",
  end: "text-[11px] leading-[14px] font-medium text-node-end",
}

// A loop handle, or the no port's spare side, is drawn only while an edge uses it; it still takes a drag.
const UNSEEN = "handle-unseen"

export function NodeCard({ id, data: { node, invalid, run, limited = [] }, selected }: NodeProps<StepNode>) {
  // The no port has a handle at the top and one at the bottom; only the one its edge uses is drawn.
  const noAtTop = useNodeConnections({ id, handleType: "source", handleId: NO_TOP }).length > 0
  const used = usedPorts(node.type, useNodeConnections({ id, handleType: "source" }).map(c => c.sourceHandle))
  const loopsOut = useNodeConnections({ id, handleType: "source", handleId: "loop-out" }).length > 0
  const loopsIn = useNodeConnections({ id, handleType: "target", handleId: "loop-in" }).length > 0
  const loopOut = loopsOut ? undefined : UNSEEN
  const loopIn = loopsIn ? "handle-in" : UNSEEN
  const skills = node.type === "agent" ? node.skills : []
  const sub = subtitle(node)
  const catalog = useCatalog()
  const { kind } = SHAPES[node.type]
  const box = SIZE[kind]
  const { chip, text, centred } = face(kind)
  const inset = sideInset(kind, box)

  return (
    <div className="relative" style={{ width: box.width, height: box.height }}>
      <NodeShape type={node.type} width={box.width} height={box.height} stroke={node.type === "end" ? END_STROKE : STROKE} radius={CORNER[node.type]} selected={selected} invalid={invalid} failed={node.type === "end" && node.outcome === "failed"} className="absolute inset-0" />

      {node.type !== "trigger" && <Handle id="in" type="target" position={Position.Left} style={{ left: inset }} className="handle-in" />}

      <NodeChip node={node} catalog={catalog} size={chip.size} icon={chip.icon} radius={chip.radius} className="absolute" style={{ left: chip.left, top: chip.top }} data-testid="node-chip" />
      <div data-testid="node-text" className="absolute flex flex-col justify-center" style={text}>
        {centred ? (
          // A diamond can't hold left-aligned text, so its name is one centred line and its type is left to its shape.
          <h3 title={node.label} className="truncate text-center text-[13px] leading-[16px] font-semibold text-base-content">{node.label}</h3>
        ) : (
          <>
            <h3 title={node.label} className="line-clamp-2 text-[13px] leading-[15px] font-semibold break-words text-base-content">{node.label}</h3>
            {sub ? <span className="truncate font-mono text-[10.5px] leading-[14px] text-[#9a9aa6]">{sub}</span> : (
              <div className="flex items-center gap-1 overflow-hidden whitespace-nowrap">
                <span className={TYPE_WORD[node.type]}>{node.type}</span>
                {skills.map(s => <span key={s} className="inline-flex h-[14px] items-center rounded-[4px] bg-[#2a2a32] px-1 text-[10px] text-[#cfd2ff]">{s}</span>)}
              </div>
            )}
          </>
        )}
      </div>
      {/* Over the corner and out of the text, so a Node is the same size before and during a Run. */}
      {run && <span className="absolute top-0 right-0 z-10 -translate-y-1/2"><RunBadge run={run} /></span>}

      {/* An End has no way out, so no loop either. */}
      {node.type === "end" ? null : node.type === "decision" ? (
        <>
          {/* The loop handles sit on the diamond's lower edges, so they stay clear of the no port at its bottom point. */}
          <Handle id="loop-out" type="source" position={Position.Bottom} style={LOOP_OUT_ON_DIAMOND} className={loopOut} />
          <Handle id="loop-in" type="target" position={Position.Bottom} style={LOOP_IN_ON_DIAMOND} className={loopIn} />
        </>
      ) : (
        <>
          <Handle id="loop-out" type="source" position={Position.Bottom} className={loopOut} />
          <Handle id="loop-in" type="target" position={Position.Bottom} className={loopIn} />
        </>
      )}
      {PORTS[node.type].map((port, i) => <PortHandle key={port.id} port={port} unseen={noAtTop && node.type === "decision" && port.id === "no"} unused={!used.has(port.id)} limited={limited.includes(port.id)} named={PORTS[node.type].length > 1} {...placement(node, port, i, inset)} />)}
      {/* The no port faces its target, so it has a second handle at the top; toFlow picks between them, and the name goes with the one drawn. */}
      {node.type === "decision" && <PortHandle id={NO_TOP} port={PORTS.decision[1]!} position={Position.Top} unseen={!noAtTop} unused={!used.has("no")} limited={limited.includes(NO_TOP)} />}
    </div>
  )
}

// Full class strings, so Tailwind sees them whole.
const BADGE: Record<NodeRunState["status"]["kind"], string> = {
  running: "badge badge-sm badge-neutral gap-1",
  finished: "badge badge-sm badge-success gap-1",
  waiting: "badge badge-sm badge-warning gap-1",
  failed: "badge badge-sm badge-error gap-1",
  "timed-out": "badge badge-sm badge-neutral gap-1",
  stopped: "badge badge-sm badge-neutral gap-1",
}

function RunBadge({ run: { status, passes } }: { run: NodeRunState }) {
  const title = status.kind === "failed" || status.kind === "timed-out" ? status.reason : status.kind === "waiting" ? `until ${status.until}` : undefined

  return (
    <span className={BADGE[status.kind]} title={title}>
      {status.kind === "running" && <span className="loading loading-spinner loading-xs" />}
      {status.kind === "timed-out" ? "timed out" : status.kind}
      {passes > 1 && <span className="font-mono">×{passes}</span>}
    </span>
  )
}

type Placement = { position: Position; style?: CSSProperties }

// The first port leaves right, as the Flow reads; a branch's other way goes down, a timeout up.
function placement(node: FlowNode, port: Port, index: number, inset: number): Placement {
  if (index === 0) return { position: Position.Right, style: { right: inset } }
  // Off the top centre, where its name would sit on the Node's own.
  if (port.kind === "timeout") return { position: Position.Top, style: { left: "75%" } }
  // Off the bottom centre, where a non-diamond node's loop-out handle sits.
  return { position: Position.Bottom, style: node.type === "decision" ? undefined : { left: "75%" } }
}

// `named` is false for a node's only port: with one way out, "out" says nothing. Names sit outside the shape, by the handle (app.css).
type PortHandleProps = Placement & { port: Port; id?: string; unseen?: boolean; unused?: boolean; limited?: boolean; named?: boolean }

function PortHandle({ port, id = port.id, position, style, unseen = false, unused = false, limited = false, named = true }: PortHandleProps) {
  const classes = [handleClass(port.kind), unseen && UNSEEN, unused && "handle-unused", limited && "handle-limited"].filter(Boolean).join(" ")

  return (
    <Handle id={id} type="source" position={position} style={style} className={classes}>
      {named && <span className="handle-label">{port.label}</span>}
    </Handle>
  )
}
