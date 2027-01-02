import { Controls, MiniMap, ReactFlow, useReactFlow, type Dimensions, type Edge, type NodeChangeset, type Viewport } from "@xyflow/react"
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import type { Flow } from "@fl0/graph"
import { estimatedSize } from "../lib/layout.ts"
import { toFlow, type CanvasNode } from "../lib/toFlow.ts"
import { OffscreenNames } from "./OffscreenNames.tsx"
import { useZoomBand } from "../lib/zoom.ts"
import { BendEdge, SmoothBendableEdge } from "../edges/BendEdge.tsx"
import { LoopEdge } from "../edges/LoopEdge.tsx"
import { RunEdge } from "../edges/RunEdge.tsx"
import { NodeCard } from "../nodes/NodeCard.tsx"
import { NoteCard } from "../nodes/NoteCard.tsx"
import { RunMarker } from "../nodes/RunMarker.tsx"

// The editor's own, so a Flow is drawn as it is edited; with no EdgeEditingContext here, the edges offer no bend handles.
const nodeTypes = { step: NodeCard, run: RunMarker, note: NoteCard }
const edgeTypes = { loop: LoopEdge, bend: BendEdge, run: RunEdge, smoothstep: SmoothBendableEdge }

// A stacked compare pane is short, so the compact fit leaves room for every Node; xyflow reads a bare number as pixels.
export const COMPACT_FIT = { padding: "10%" } as const

export type CanvasView = { nodes: CanvasNode[]; edges: Edge[] }

type Props = {
  flow: Flow
  // Lays something over the drawn Flow, such as a Run's state or a version's changes; keep it stable, it reruns on change.
  decorate?: (view: CanvasView) => CanvasView
  picked?: string
  onPick?(nodeId: string | undefined): void
  nodeColor?: (node: CanvasNode) => string
  // Given both, the viewport is held outside, so two canvases can pan and zoom together.
  viewport?: Viewport
  onViewport?(viewport: Viewport): void
  // One of two stacked Runs: fitted with room around it, and zoomable further out.
  compact?: boolean
  children?: ReactNode
}

// A Flow on a canvas nothing can be changed on: the Runs view and the compare view draw on it.
export function ReadOnlyCanvas({ flow, decorate, picked, onPick, nodeColor, viewport, onViewport, compact = false, children }: Props) {
  const [measured, setMeasured] = useState<Map<string, Dimensions>>(new Map())
  // Tells app.css how far out the canvas is zoomed, without re-rendering a Node.
  const zoom = useZoomBand()
  const { fitView } = useReactFlow()

  // A shared viewport is set by the first fit, made from estimated sizes; once the Nodes are measured, fit again.
  const fitted = useRef(false)
  useEffect(() => {
    if (!compact || fitted.current || !measured.size) return
    const timer = setTimeout(() => {
      fitted.current = true
      void fitView(COMPACT_FIT)
    }, 250)

    return () => clearTimeout(timer)
  }, [compact, flow, measured])

  const view = useMemo(() => {
    const { nodes, edges } = toFlow(flow, undefined, n => measured.get(n.id) ?? estimatedSize(n), { readOnly: true })
    const drawn = { nodes: nodes.map((n): CanvasNode => ({ ...n, selected: n.id === picked, measured: measured.get(n.id) })), edges }

    return decorate ? decorate(drawn) : drawn
  }, [flow, measured, picked, decorate])

  // Only sizes are kept, which the edges need to route; nothing here moves, selects or removes a Node.
  function keepSizes(changes: NodeChangeset<CanvasNode>) {
    const sized: [string, Dimensions][] = []
    for (const c of changes.toArray()) {
      if (c.type === "dimensions" && c.dimensions) sized.push([c.id, c.dimensions])
    }

    if (sized.length) setMeasured(m => new Map([...m, ...sized]))
  }

  return (
    <ReactFlow
      nodes={view.nodes}
      edges={view.edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      onNodesChange={keepSizes}
      ref={zoom.ref}
      onInit={zoom.onInit}
      onMove={(e, v) => { zoom.onMove(e, v); onViewport?.(v) }}
      {...(viewport && { viewport, onViewportChange: onViewport })}
      nodesDraggable={false}
      nodesConnectable={false}
      nodesFocusable={false}
      edgesFocusable={false}
      edgesReconnectable={false}
      // Nothing is selectable, so no edge shows as selected; a Node with a click handler still takes the click.
      elementsSelectable={false}
      deleteKeyCode={null}
      forceColorMode="dark"
      fitView={compact || !viewport}
      {...(compact ? { fitViewOptions: COMPACT_FIT } : {})}
      // Lower than the editor's: the whole of a long Flow has to fit beside two side columns.
      // Half the height again in a stacked compare, so a long Flow can still be seen whole.
      minZoom={compact ? 0.03 : 0.1}
      onNodeClick={(_, n) => n.type === "step" && onPick?.(n.id)}
      onPaneClick={() => onPick?.(undefined)}
    >
      {!compact && <OffscreenNames minimap={Boolean(nodeColor)} />}
      <Controls showInteractive={false} />
      {nodeColor && <MiniMap pannable zoomable nodeColor={nodeColor} nodeStrokeWidth={0} nodeBorderRadius={4} />}
      {children}
    </ReactFlow>
  )
}
