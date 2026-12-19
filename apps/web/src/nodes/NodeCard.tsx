import { useLayoutEffect, useState } from "react"
import type { CSSProperties } from "react"
import { Handle, Position, useNodeConnections, type NodeProps } from "@xyflow/react"
import { PORTS, type FlowNode, type Port } from "@fl0/graph"
import { handleClass, NO_TOP } from "../lib/ports.ts"
import type { NodeRunState } from "../lib/runOverlay.ts"
import type { StepNode } from "../lib/toFlow.ts"
import { useCatalog } from "../lib/catalog.ts"
import { NodeIcon } from "./icons.tsx"
import { NodeShape } from "./NodeShape.tsx"
import { CONTENT_WIDTH, CORNER, SHAPES, frame, sideInset } from "./shapes.ts"
import { subtitle } from "./subtitle.ts"

const STROKE = 1.5
// An End's line is twice as heavy, so it and a trigger, the same pill, differ without colour.
const END_STROKE = 3
// A quarter of the way in from a corner, the diamond's lower edge is three quarters of the way down.
const LOOP_OUT_ON_DIAMOND = { left: "25%", top: "75%", bottom: "auto", transform: "translate(-50%, -50%)" }
const LOOP_IN_ON_DIAMOND = { ...LOOP_OUT_ON_DIAMOND, left: "75%" }

// A loop handle, or the no port's spare side, is drawn only while an edge uses it; it still takes a drag.
const UNSEEN = "handle-unseen"

export function NodeCard({ id, data: { node, invalid, run }, selected }: NodeProps<StepNode>) {
  // The no port has a handle at the top and one at the bottom; only the one its edge uses is drawn.
  const noAtTop = useNodeConnections({ id, handleType: "source", handleId: NO_TOP }).length > 0
  const loopsOut = useNodeConnections({ id, handleType: "source", handleId: "loop-out" }).length > 0
  const loopsIn = useNodeConnections({ id, handleType: "target", handleId: "loop-in" }).length > 0
  const loopOut = loopsOut ? undefined : UNSEEN
  const loopIn = loopsIn ? "handle-in" : UNSEEN
  const skills = node.type === "agent" ? node.skills : []
  const sub = subtitle(node)
  const catalog = useCatalog()
  const { kind } = SHAPES[node.type]
  const [content, setContent] = useState<HTMLDivElement | null>(null)
  const contentHeight = useHeight(content)
  const contentWidth = CONTENT_WIDTH[kind]
  const box = frame(kind, { width: contentWidth, height: contentHeight })
  const inset = sideInset(kind, box)

  return (
    <div className="relative" style={{ width: box.width, height: box.height }}>
      <NodeShape type={node.type} width={box.width} height={box.height} stroke={node.type === "end" ? END_STROKE : STROKE} radius={CORNER[node.type]} selected={selected} invalid={invalid} failed={node.type === "end" && node.outcome === "failed"} className="absolute inset-0" />

      {node.type !== "trigger" && <Handle id="in" type="target" position={Position.Left} style={{ left: inset }} className="handle-in" />}

      <div
        ref={setContent}
        className="absolute flex flex-col items-center gap-2 text-center"
        style={{ top: box.contentY, left: (box.width - contentWidth) / 2, width: contentWidth }}
      >
        <span className="inline-flex items-center gap-2 text-xs">
          <NodeIcon node={node} catalog={catalog} />
          <span className="opacity-60">{node.type}</span>
        </span>
        {run && <RunBadge run={run} />}
        <h3 className="text-sm leading-tight font-semibold text-balance break-words">{node.label}</h3>
        {/* An End's reason is prose, so it wraps between words; other subtitles are ids and events, which may break anywhere. */}
        {sub && <span className={node.type === "end" ? "font-mono text-xs opacity-70 break-words" : "font-mono text-xs opacity-70 break-all"}>{sub}</span>}
        {skills.length > 0 && (
          <div className="flex flex-wrap justify-center gap-1">
            {skills.map(s => <span key={s} className="inline-flex h-[14px] items-center rounded-[4px] bg-[#2a2a32] px-1 text-[10px] text-[#cfd2ff]">{s}</span>)}
          </div>
        )}
      </div>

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
      {PORTS[node.type].map((port, i) => <PortHandle key={port.id} port={port} unseen={noAtTop && node.type === "decision" && port.id === "no"} onPoint={onPoint(node, i)} named={PORTS[node.type].length > 1} {...placement(node, port, i, inset)} />)}
      {/* The no port faces its target, so it has a second handle at the top; toFlow picks between them. */}
      {node.type === "decision" && <PortHandle id={NO_TOP} port={PORTS.decision[1]!} position={Position.Top} unseen={!noAtTop} onPoint />}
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

// A diamond's ports are all on its points, and a hexagon's first on its right one, where the shape is too narrow for a name.
const onPoint = (node: FlowNode, index: number) => node.type === "decision" || (node.type === "gate" && index === 0)

type Placement = { position: Position; style?: CSSProperties }

// The first port leaves right, as the Flow reads; a branch's other way goes down, a timeout up.
function placement(node: FlowNode, port: Port, index: number, inset: number): Placement {
  if (index === 0) return { position: Position.Right, style: { right: inset } }
  if (port.kind === "timeout") return { position: Position.Top }
  // Off the bottom centre, where a non-diamond node's loop-out handle sits.
  return { position: Position.Bottom, style: node.type === "decision" ? undefined : { left: "75%" } }
}

// `named` is false for a node's only port: with one way out, "out" says nothing.
type PortHandleProps = Placement & { port: Port; id?: string; unseen?: boolean; onPoint?: boolean; named?: boolean }

function PortHandle({ port, id = port.id, position, style, unseen = false, onPoint = false, named = true }: PortHandleProps) {
  const classes = [handleClass(port.kind), unseen && UNSEEN, onPoint && "handle-on-point"].filter(Boolean).join(" ")

  return (
    <Handle id={id} type="source" position={position} style={style} className={classes}>
      {named && <span className="handle-label">{port.label}</span>}
    </Handle>
  )
}

// The shape is sized from its content, which wraps to a height only the browser knows.
function useHeight(el: HTMLElement | null): number {
  const [height, setHeight] = useState(0)

  useLayoutEffect(() => {
    if (!el) return
    setHeight(el.offsetHeight)
    const observer = new ResizeObserver(() => setHeight(el.offsetHeight))
    observer.observe(el)
    return () => observer.disconnect()
  }, [el])

  return height
}
