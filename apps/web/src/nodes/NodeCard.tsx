import { useLayoutEffect, useState } from "react"
import { Handle, Position, type NodeProps } from "@xyflow/react"
import type { CanvasNode } from "../lib/toFlow.ts"
import { NodeShape } from "./NodeShape.tsx"
import { CONTENT_WIDTH, SHAPES, frame, sideInset } from "./shapes.ts"
import { subtitle } from "./subtitle.ts"

const STROKE = 2

export function NodeCard({ data: { node, invalid }, selected }: NodeProps<CanvasNode>) {
  const skills = node.type === "agent" ? node.skills : []
  const sub = subtitle(node)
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
        <span className="text-xs opacity-60">{node.type}</span>
        <h3 className="text-sm leading-tight font-semibold text-balance break-words">{node.label}</h3>
        {sub && <span className="font-mono text-xs opacity-70 break-all">{sub}</span>}
        {skills.length > 0 && (
          <div className="flex flex-wrap justify-center gap-1">
            {skills.map(s => <span key={s} className="badge badge-xs badge-outline badge-primary">{s}</span>)}
          </div>
        )}
      </div>

      <Handle type="source" position={Position.Right} style={{ right: inset }} />
      <Handle id="loop-out" type="source" position={Position.Bottom} />
      <Handle id="loop-in" type="target" position={Position.Bottom} />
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
