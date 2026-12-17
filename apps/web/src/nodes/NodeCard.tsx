import { useLayoutEffect, useState } from "react"
import type { CSSProperties } from "react"
import { Handle, Position, type NodeProps } from "@xyflow/react"
import { PORTS, type FlowNode, type Port } from "@fl0/graph"
import { handleClass, NO_TOP } from "../lib/ports.ts"
import type { NodeRunState } from "../lib/runOverlay.ts"
import type { StepNode } from "../lib/toFlow.ts"
import { useCatalog } from "../lib/catalog.ts"
import { NodeIcon } from "./icons.tsx"
import { NodeShape } from "./NodeShape.tsx"
import { CONTENT_WIDTH, SHAPES, frame, sideInset } from "./shapes.ts"
import { subtitle } from "./subtitle.ts"

const STROKE = 2
// A quarter of the way in from a corner, the diamond's lower edge is three quarters of the way down.
const LOOP_OUT_ON_DIAMOND = { left: "25%", top: "75%", bottom: "auto", transform: "translate(-50%, -50%)" }
const LOOP_IN_ON_DIAMOND = { ...LOOP_OUT_ON_DIAMOND, left: "75%" }

export function NodeCard({ data: { node, invalid, run }, selected }: NodeProps<StepNode>) {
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
      <NodeShape type={node.type} width={box.width} height={box.height} stroke={STROKE} selected={selected} invalid={invalid} failed={node.type === "end" && node.outcome === "failed"} className="absolute inset-0" />

      {node.type !== "trigger" && <Handle id="in" type="target" position={Position.Left} style={{ left: inset }} />}

      <div
        ref={setContent}
        className="absolute flex flex-col items-center gap-1 text-center"
        style={{ top: box.contentY, left: (box.width - contentWidth) / 2, width: contentWidth }}
      >
        <span className="inline-flex items-center gap-1 text-xs">
          <NodeIcon node={node} catalog={catalog} />
          <span className="opacity-60">{node.type}</span>
        </span>
        {run && <RunBadge run={run} />}
        <h3 className="text-sm leading-tight font-semibold text-balance break-words">{node.label}</h3>
        {/* An End's reason is prose, so it wraps between words; other subtitles are ids and events, which may break anywhere. */}
        {sub && <span className={node.type === "end" ? "font-mono text-xs opacity-70 break-words" : "font-mono text-xs opacity-70 break-all"}>{sub}</span>}
        {skills.length > 0 && (
          <div className="flex flex-wrap justify-center gap-1">
            {skills.map(s => <span key={s} className="badge badge-xs badge-outline badge-primary">{s}</span>)}
          </div>
        )}
      </div>

      {/* An End has no way out, so no loop either. */}
      {node.type === "end" ? null : node.type === "decision" ? (
        <>
          {/* The loop handles sit on the diamond's lower edges, so they stay clear of the no port at its bottom point. */}
          <Handle id="loop-out" type="source" position={Position.Bottom} style={LOOP_OUT_ON_DIAMOND} />
          <Handle id="loop-in" type="target" position={Position.Bottom} style={LOOP_IN_ON_DIAMOND} />
        </>
      ) : (
        <>
          <Handle id="loop-out" type="source" position={Position.Bottom} />
          <Handle id="loop-in" type="target" position={Position.Bottom} />
        </>
      )}
      {PORTS[node.type].map((port, i) => <PortHandle key={port.id} port={port} {...placement(node, port, i, inset)} />)}
      {/* The no port faces its target, so it has a second handle at the top; toFlow picks between them. */}
      {node.type === "decision" && <PortHandle id={NO_TOP} port={PORTS.decision[1]!} position={Position.Top} />}
    </div>
  )
}

// Full class strings, so Tailwind sees them whole.
const BADGE: Record<NodeRunState["status"]["kind"], string> = {
  running: "badge badge-sm badge-info gap-1",
  finished: "badge badge-sm badge-success gap-1",
  waiting: "badge badge-sm badge-warning gap-1",
  failed: "badge badge-sm badge-error gap-1",
  "timed-out": "badge badge-sm badge-neutral gap-1",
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
  if (port.kind === "timeout") return { position: Position.Top }
  // Off the bottom centre, where a non-diamond node's loop-out handle sits.
  return { position: Position.Bottom, style: node.type === "decision" ? undefined : { left: "75%" } }
}

function PortHandle({ port, id = port.id, position, style }: Placement & { port: Port; id?: string }) {
  return (
    <Handle id={id} type="source" position={position} style={style} className={handleClass(port.kind)}>
      <span className="handle-label">{port.label}</span>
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
