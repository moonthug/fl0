import { useLayoutEffect, useState } from "react"
import { Handle, Position, type NodeProps } from "@xyflow/react"
import { NO_BOTTOM, NO_TOP, YES } from "../lib/decisionPorts.ts"
import { TIMEOUT } from "../lib/timeoutPort.ts"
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

export function NodeCard({ data: { node, invalid }, selected }: NodeProps<StepNode>) {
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
      <NodeShape type={node.type} width={box.width} height={box.height} stroke={STROKE} selected={selected} invalid={invalid} className="absolute inset-0" />

      <Handle type="target" position={Position.Left} style={{ left: inset }} />

      <div
        ref={setContent}
        className="absolute flex flex-col items-center gap-1 text-center"
        style={{ top: box.contentY, left: (box.width - contentWidth) / 2, width: contentWidth }}
      >
        <span className="inline-flex items-center gap-1 text-xs">
          <NodeIcon node={node} catalog={catalog} />
          <span className="opacity-60">{node.type}</span>
        </span>
        <h3 className="text-sm leading-tight font-semibold text-balance break-words">{node.label}</h3>
        {sub && <span className="font-mono text-xs opacity-70 break-all">{sub}</span>}
        {skills.length > 0 && (
          <div className="flex flex-wrap justify-center gap-1">
            {skills.map(s => <span key={s} className="badge badge-xs badge-outline badge-primary">{s}</span>)}
          </div>
        )}
      </div>

      {node.type === "decision" ? (
        <>
          <Handle id={YES} type="source" position={Position.Right} style={{ right: inset }} />
          <Handle id={NO_BOTTOM} type="source" position={Position.Bottom} />
          <Handle id={NO_TOP} type="source" position={Position.Top} />
          {/* The loop handles sit on the diamond's lower edges, so they stay clear of the no port at its bottom point. */}
          <Handle id="loop-out" type="source" position={Position.Bottom} style={LOOP_OUT_ON_DIAMOND} />
          <Handle id="loop-in" type="target" position={Position.Bottom} style={LOOP_IN_ON_DIAMOND} />
        </>
      ) : (
        <>
          <Handle type="source" position={Position.Right} style={{ right: inset }} />
          <Handle id="loop-out" type="source" position={Position.Bottom} />
          <Handle id="loop-in" type="target" position={Position.Bottom} />
          {/* A human node's timeout port is its own side, so drawing from it makes a timeout edge. */}
          {node.type === "human" && <Handle id={TIMEOUT} type="source" position={Position.Top} className="handle-timeout" title="on timeout" />}
        </>
      )}
    </div>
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
