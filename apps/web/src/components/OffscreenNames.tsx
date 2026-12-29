import { Position, useEdges, useNodes, useReactFlow, useViewport, useViewportStore } from "@xyflow/react"
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from "lucide-react"
import { useMemo, useRef } from "react"
import { RUN_SOURCE, type NodeType } from "@fl0/graph"
import { CHIP } from "../edges/LimitChip.tsx"
import { chipAt } from "../edges/limitChip.ts"
import { lineOf, runLineOf } from "../lib/edgeLine.ts"
import { SIGN_HEIGHT, signsFor, type Rect, type Side, type Sign } from "../lib/offscreen.ts"
import type { CanvasNode, EdgeData } from "../lib/toFlow.ts"
import { useHovered, type Hovered } from "../lib/useHovered.ts"
import { nodeSize } from "../nodes/shapes.ts"

// Full class strings, so Tailwind sees them whole.
const DOT: Record<NodeType, string> = {
  trigger: "bg-node-trigger",
  agent: "bg-node-agent",
  script: "bg-node-script",
  gate: "bg-node-gate",
  decision: "bg-node-decision",
  store: "bg-node-store",
  human: "bg-node-human",
  subflow: "bg-node-subflow",
  end: "bg-node-end",
}
const ARROW: Record<Side, typeof ChevronLeft> = { left: ChevronLeft, right: ChevronRight, top: ChevronUp, bottom: ChevronDown }
// The run marker's drawn size, near enough, before React Flow has measured it.
const MARKER = { width: 80, height: 24 }
// What React Flow draws over the canvas's bottom corners, their margins included.
const CONTROLS = { width: 45, height: 125 }
const MINIMAP = { width: 220, height: 170 }
const MAX_NAME = 180
const LETTER = 6.6
// The arrow, the dot, their gaps and the pill's own padding.
const AROUND = 68
const WAY = { from: 28, to: 14 }

const nameOf = (n: CanvasNode) => (n.type === "step" ? n.data.node.label : "Run stopped")
const lineColour = (className = "") => (/edge-(failure|invalid)/.test(className) ? "border-[color:var(--state-fail)]" : className.includes("edge-timeout") ? "border-[color:var(--state-wait)]" : "border-[color:var(--edge)]")

// Point at an edge, or at a Node for all of its edges, to see the names of the Nodes they join that are off screen; clicking one goes there.
// `minimap` when the canvas has one, so no name hides under it.
export function OffscreenNames({ minimap = false }: { minimap?: boolean }) {
  const root = useRef<HTMLDivElement>(null)
  const [hovered, clear] = useHovered(root)

  return (
    <div ref={root} className="pointer-events-none absolute inset-0 z-[4] overflow-hidden">
      {hovered && <Names hovered={hovered} minimap={minimap} onGone={clear} />}
    </div>
  )
}

const joins = ({ kind, id }: Hovered, edge: { id: string; source: string; target: string }) => (kind === "edge" ? edge.id === id : edge.source === id || edge.target === id)

function Names({ hovered, minimap, onGone }: { hovered: Hovered; minimap: boolean; onGone(): void }) {
  const nodes = useNodes<CanvasNode>()
  const edges = useEdges()
  const { x, y, zoom } = useViewport()
  const width = useViewportStore(s => s.width)
  const height = useViewportStore(s => s.height)
  const { setCenter } = useReactFlow()

  const byId = useMemo(() => new Map(nodes.map(n => [n.id, n])), [nodes])
  const drawn = useMemo(() => new Map(nodes.map((n): [string, Rect] => [n.id, { ...n.position, ...(n.type === "step" ? nodeSize(n.data.node) : { ...MARKER, ...n.measured }) }])), [nodes])
  const lines = useMemo(() => edges.flatMap(edge => {
    const [from, to] = [byId.get(edge.source), byId.get(edge.target)]
    if (edge.hidden || !from || to?.type !== "step") return []
    const box = drawn.get(edge.source)!
    const points = from.type === "step" ? lineOf(edge, from.data.node, to.data.node) : edge.source === RUN_SOURCE ? runLineOf(edge, { x: box.x + box.width, y: box.y + box.height / 2 }, to.data.node) : []

    // The limit's chip, which a name must not cover.
    const chip = (edge.data as EdgeData | undefined)?.limit ? chipAt(points[0]!, Position.Right, points[1]) : undefined

    return [{ id: edge.id, source: edge.source, target: edge.target, points, chip }]
  }), [edges, byId, drawn])

  if (!width || !height) return null
  const onScreen = (p: { x: number; y: number }) => ({ x: p.x * zoom + x, y: p.y * zoom + y })
  const boxes = new Map([...drawn].map(([id, b]): [string, Rect] => [id, { ...onScreen(b), width: b.width * zoom, height: b.height * zoom }]))
  const chips = lines.flatMap(({ chip }) => (chip ? [{ ...onScreen({ x: chip.x - CHIP.width / 2, y: chip.y - CHIP.height / 2 }), width: CHIP.width * zoom, height: CHIP.height * zoom }] : []))
  const signs = signsFor(
    lines.filter(l => joins(hovered, l)).map(l => ({ ...l, points: l.points.map(onScreen) })),
    boxes,
    { width, height },
    (id, way) => Math.min(nameOf(byId.get(id)!).length * LETTER, MAX_NAME) + AROUND + WAY[way],
    [{ x: 0, y: height - CONTROLS.height, ...CONTROLS }, ...(minimap ? [{ x: width - MINIMAP.width, y: height - MINIMAP.height, ...MINIMAP }] : []), ...chips],
  )
  const classOf = new Map(edges.map(e => [e.id, e.className]))

  function goTo(id: string) {
    const box = drawn.get(id)!
    void setCenter(box.x + box.width / 2, box.y + box.height / 2, { zoom, duration: 400 })
    onGone()
  }

  return (
    <>
      {signs.map(sign => <SignButton key={sign.key} sign={sign} node={byId.get(sign.node)!} border={lineColour(classOf.get(sign.edge))} onGo={() => goTo(sign.node)} />)}
    </>
  )
}

function SignButton({ sign, node, border, onGo }: { sign: Sign; node: CanvasNode; border: string; onGo(): void }) {
  const Arrow = ARROW[sign.side]
  const name = nameOf(node)
  const arrow = <Arrow size={14} aria-hidden className="shrink-0" />

  return (
    <button
      type="button"
      data-keeps-hover
      className={`nodrag nopan pointer-events-auto absolute left-0 top-0 flex cursor-pointer items-center gap-1.5 rounded-full border bg-[#1d1d22] px-2 text-xs font-semibold text-base-content hover:bg-base-300 ${border}`}
      style={{ transform: `translate(${sign.x}px, ${sign.y}px)`, width: sign.width, height: SIGN_HEIGHT }}
      onClick={onGo}
      title={`Go to ${name}`}
    >
      {sign.side !== "right" && arrow}
      <span className={`size-2 shrink-0 rounded-full ${node.type === "step" ? DOT[node.data.node.type] : "bg-[color:var(--state-fail)]"}`} />
      <span className="shrink-0 font-normal text-base-content/60">{sign.way}</span>
      <span className="min-w-0 flex-1 truncate text-left">{name}</span>
      {sign.side === "right" && arrow}
    </button>
  )
}
