import type { ReactNode } from "react"
import { clockTime } from "../lib/runList.ts"
import { useEffect, type CSSProperties } from "react"
import { Handle, Position, useNodeConnections, useUpdateNodeInternals, type NodeProps } from "@xyflow/react"
import { OTHERWISE, PORTS, portsOf, type FlowNode, type NodeType, type Port } from "@fl0/graph"
import { handleClass, NO_TOP, usedPorts } from "../lib/ports.ts"
import { progressText, type NodeRunState } from "../lib/runOverlay.ts"
import type { StepNode } from "../lib/toFlow.ts"
import { useCatalog } from "../lib/catalog.ts"
import { NodeChip } from "./icons.tsx"
import { DiffMark } from "../components/DiffMark.tsx"
import { BRANCH_AT, DIAMOND_LOOP } from "./handles.ts"
import { NodeShape } from "./NodeShape.tsx"
import { CORNER, PIP_RADIUS, ROW, TIMEOUT_AT, face, fit, nodeSize, pipAt, rowTop, shapeOf, sideInset, type Size, type ShapeKind } from "./shapes.ts"
import { ResumeBadge } from "./ResumeBadge.tsx"
import { UndoBadge } from "./UndoBadge.tsx"
import { subtitle } from "./subtitle.ts"
import { SubflowLive } from "./SubflowLive.tsx"
import { typeName } from "./typeName.ts"

const percent = (share: number) => `${share * 100}%`

const STROKE = 1.5
// An End's line is twice as heavy, so it and a trigger, the same pill, differ without colour.
const END_STROKE = 3
// Halfway along the diamond's lower left side.
const LOOP_OUT_ON_DIAMOND = { left: percent(DIAMOND_LOOP.out), top: percent(DIAMOND_LOOP.down), bottom: "auto", transform: "translate(-50%, -50%)" }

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

// The most lines of name a Node shows at its height, as full class strings, so Tailwind sees them whole.
const CLAMP: Record<number, string> = { 2: "line-clamp-2", 3: "line-clamp-3", 4: "line-clamp-4" }

// A loop handle, or the no port's spare side, is drawn only while an edge uses it; it still takes a drag.
const UNSEEN = "handle-unseen"

export function NodeCard({ id, data: { node, invalid, run, limited = [], untouched = false, diff, subflow }, selected }: NodeProps<StepNode>) {
  // The no port has a handle at the top and one at the bottom; only the one its edge uses is drawn.
  const noAtTop = useNodeConnections({ id, handleType: "source", handleId: NO_TOP }).length > 0
  const used = usedPorts(node, useNodeConnections({ id, handleType: "source" }).map(c => c.sourceHandle))
  const loopsOut = useNodeConnections({ id, handleType: "source", handleId: "loop-out" }).length > 0
  const loopOut = loopsOut ? undefined : UNSEEN
  const skills = node.type === "agent" ? node.skills : []
  // An End the Run never reached has no outcome yet, so it shows its type word, not a design-time result.
  const shown = run && runState(node, run)
  // On a Run, a subflow with several child Runs counts them where its subtitle was.
  const sub = shown?.progress && shown.progress.total > 1 ? progressText(shown.progress) : node.type === "end" && untouched ? undefined : subtitle(node, subflow)
  // A running subflow shows what its child Run is doing in place of the count.
  const live = node.type === "subflow" && shown?.status.kind === "running" && shown.progress?.children.some(c => c.status === "running") ? shown.progress : undefined
  const failed = shown ? shown.status.kind === "failed" : !untouched && node.type === "end" && node.outcome === "failed"
  const catalog = useCatalog()
  const kind = shapeOf(node)
  const ports = portsOf(node)
  // React Flow finds a Node's handles again only when it changes size, so a case renamed or moved would lose its edge.
  const remeasure = useUpdateNodeInternals()
  const rows = kind === "switch" ? JSON.stringify(ports.map(p => p.id)) : ""
  useEffect(() => { if (rows) remeasure(id) }, [remeasure, id, rows])

  const box = nodeSize(node)
  const { height, lines } = fit(kind, node.label)
  const { chip, text, centred } = face(kind, height)
  const clamp = CLAMP[lines]
  const inset = sideInset(kind, box)
  // A decision's name moves under its diamond while its no leaves from the top, where the name would be.
  const name = centred && noAtTop ? { ...text, top: box.height - text.top - text.height } : text

  // The Node's name and second line; a running subflow hands its live line in, drawn where the count was.
  const textOf = (liveLine: ReactNode | undefined) => (
    <div data-testid="node-text" className={`node-text absolute flex flex-col ${!centred ? "justify-center" : noAtTop ? "justify-start" : "justify-end"}`} style={name}>
      {centred ? (
          // A diamond's name sits outside it, centred, and its type is left to its shape.
          <h3 title={node.label} className={`${clamp} text-center text-[13px] leading-[15px] font-semibold break-words text-base-content`}>{node.label}</h3>
        ) : (
          <>
            <h3 title={node.label} className={`${clamp} text-[13px] leading-[15px] font-semibold break-words text-base-content`}>{node.label}</h3>
            {liveLine != null ? liveLine : sub ? <span className="truncate font-mono text-[10.5px] leading-[14px] text-[#9a9aa6]">{sub}</span> : (
              <div className="flex items-center gap-1 overflow-hidden whitespace-nowrap">
                <span className={TYPE_WORD[node.type]}>{typeName(kind === "switch" ? "switch" : node.type)}</span>
                {skills.map(s => <span key={s} className="inline-flex h-[14px] items-center rounded-[4px] bg-[#2a2a32] px-1 text-[10px] text-[#cfd2ff]">{s}</span>)}
              </div>
            )}
          </>
        )}
      </div>
  )

  return (
    // group/live: hovering a running subflow shows its newest lines.
    <div className={live ? "group/live relative" : "relative"} style={{ width: box.width, height: box.height }}>
      <NodeShape type={node.type} kind={kind} width={box.width} height={box.height} stroke={node.type === "end" ? END_STROKE : STROKE} radius={CORNER[node.type]} selected={selected} invalid={invalid} failed={failed} running={shown?.status.kind === "running"} className="absolute inset-0" />

      {node.type !== "trigger" && <Handle id="in" type="target" position={Position.Left} style={{ left: inset }} className="handle-in" />}

      <NodeChip node={node} catalog={catalog} size={chip.size} icon={chip.icon} radius={chip.radius} className="node-chip absolute" style={{ left: chip.left, top: chip.top }} data-shape={kind} data-testid="node-chip" />
      {live ? <SubflowLive progress={live}>{line => textOf(line)}</SubflowLive> : textOf(undefined)}
      {kind === "switch" && ports.map((port, i) => (
        <div key={port.id} data-testid="switch-row" title={port.id} className={`node-text absolute inset-x-0 flex items-center justify-end border-t border-node-decision/25 pr-3 pl-4 text-xs ${port.id === OTHERWISE ? "text-base-content/50 italic" : "text-base-content"}`} style={{ top: rowTop(node, i), height: ROW }}>
          <span className="truncate">{port.label}</span>
        </div>
      ))}
      {/* Over the corner and out of the text, so a Node is the same size before and during a Run. */}
      <ResumeBadge node={node} />
      <UndoBadge node={node} />
      {shown && <RunPip run={shown} kind={kind} box={box} />}
      {diff && <DiffMark state={diff} radius={CORNER[node.type] ?? 8} />}

      {/* An End has no way out, so no loop either; a diamond's sits on its lower edge, clear of the no port at its bottom point. */}
      {node.type !== "end" && <Handle id="loop-out" type="source" position={Position.Bottom} style={kind === "decision" ? LOOP_OUT_ON_DIAMOND : undefined} className={loopOut} />}
      {/* A switch names each port in its row. */}
      {ports.map((port, i) => <PortHandle key={port.id} port={port} unseen={noAtTop && kind === "decision" && port.id === "no"} unused={!used.has(port.id)} limited={limited.includes(port.id)} named={kind !== "switch" && ports.length > 1} {...placement(node, port, i, inset)} />)}
      {/* The no port faces its target, so it has a second handle at the top; toFlow picks between them, and the name goes with the one drawn. */}
      {kind === "decision" && <PortHandle id={NO_TOP} port={PORTS.decision[1]!} position={Position.Top} unseen={!noAtTop} unused={!used.has("no")} limited={limited.includes(NO_TOP)} />}
    </div>
  )
}

// A reached End shows its outcome once its own step has finished: a failed End is never green.
function runState(node: FlowNode, run: NodeRunState): NodeRunState {
  if (node.type !== "end" || run.status.kind !== "finished" || node.outcome !== "failed") return run
  return { ...run, status: { kind: "failed", reason: node.reason || "failed" } }
}

const R = PIP_RADIUS
const FAR_PIP_RADIUS = 13
const FAR_PIP_INSET = 4
const PIP = 2 * R
// Dark glyphs on light pips and light on dark, so each status still reads in greyscale.
const INK = "#111113"
// The base content colour, through currentColor, so the light ink follows the theme.
const LIGHT = "currentColor"
const GLYPH = { fill: "none", strokeWidth: 2.2, strokeLinecap: "round", strokeLinejoin: "round" } as const
// Three quarters of a 5px circle's 31.4px.
const ARC = "23.56 31.42"

function Clock({ ink }: { ink: string }) {
  return (
    <>
      <circle cx={R} cy={R} r={4.5} stroke={ink} {...GLYPH} strokeWidth={1.6} />
      <path d="M9 6.6 V9 L10.7 10.2" stroke={ink} {...GLYPH} strokeWidth={1.6} />
    </>
  )
}

const PIPS: Record<NodeRunState["status"]["kind"], () => React.JSX.Element> = {
  finished: () => (
    <>
      <circle cx={R} cy={R} r={R} fill="#7be0a6" />
      <path d="M5.6 9.3 L8 11.6 L12.4 6.8" stroke={INK} {...GLYPH} />
    </>
  ),
  failed: () => (
    <>
      <circle cx={R} cy={R} r={R} fill="#ff6b4e" />
      <path d="M6.2 6.2 L11.8 11.8 M11.8 6.2 L6.2 11.8" stroke={INK} {...GLYPH} />
    </>
  ),
  running: () => (
    <>
      <circle cx={R} cy={R} r={R - 0.5} fill="#24242a" stroke="#3a3a42" strokeWidth={1} />
      <circle cx={R} cy={R} r={5} stroke={LIGHT} {...GLYPH} strokeDasharray={ARC} className="run-spin" />
    </>
  ),
  waiting: () => (
    <>
      <circle cx={R} cy={R} r={R} fill="#f7e463" />
      <Clock ink={INK} />
    </>
  ),
  "timed-out": () => (
    <>
      <circle cx={R} cy={R} r={R} fill="#3a3a42" />
      <Clock ink={LIGHT} />
    </>
  ),
  // Three dots in a row, a queue: ready but not running, and not waiting on a person either.
  queued: () => (
    <>
      <circle cx={R} cy={R} r={R - 0.5} fill="#24242a" stroke="#8a8a96" strokeWidth={1} />
      {[5.5, 9, 12.5].map(cx => <circle key={cx} cx={cx} cy={R} r={1.3} fill={LIGHT} />)}
    </>
  ),
  // A clock in the grey of what needs nobody: it goes on by itself at the reset.
  paused: () => (
    <>
      <circle cx={R} cy={R} r={R - 0.5} fill="#24242a" stroke="#8a8a96" strokeWidth={1} />
      <Clock ink={LIGHT} />
    </>
  ),
  stopped: () => (
    <>
      <circle cx={R} cy={R} r={R} fill="#3a3a42" />
      <rect x={6} y={6} width={6} height={6} rx={1} fill={LIGHT} />
    </>
  ),
}

function titleOf(status: NodeRunState["status"]): string {
  if (status.kind === "failed" || status.kind === "timed-out") return status.reason
  if (status.kind === "waiting") return `until ${status.until}`
  if (status.kind === "paused") return `Goes on at ${clockTime(status.until, Date.now())}: ${status.reason}`
  if (status.kind === "queued") return `Waiting for an agent slot, held by Runs: ${[...new Map(status.holders.map(h => [h.runId, `${h.runId} (${h.flowId})`])).values()].join(", ") || "none"}`

  return status.kind
}

// A circle on the shape's corner, half outside it, with the status as its title; absolute, so the Node keeps its size.
function RunPip({ run: { status, passes }, kind, box }: { run: NodeRunState; kind: ShapeKind; box: Size }) {
  const title = titleOf(status)
  const at = pipAt(kind, box)
  // Zoomed out, the pip is bigger and centred 4px in from the box's top-right corner (app.css).
  const far = { "--pip-far-left": `${box.width - sideInset(kind, box) - FAR_PIP_INSET - FAR_PIP_RADIUS}px`, "--pip-far-top": `${FAR_PIP_INSET - FAR_PIP_RADIUS}px` } as CSSProperties
  const Glyph = PIPS[status.kind]

  return (
    <>
      <span data-testid="run-pip" data-status={status.kind} title={title} className="run-pip pointer-events-auto absolute z-10 block text-base-content" style={{ left: at.x - R, top: at.y - R, width: PIP, height: PIP, ...far }}>
        <svg width={PIP} height={PIP} viewBox={`0 0 ${PIP} ${PIP}`} className="block size-full"><title>{title}</title><Glyph /></svg>
      </span>
      {passes > 1 && (
        <span data-testid="run-passes" className="run-passes absolute z-10 flex items-center justify-center rounded-[7px] bg-[#24242a] text-[10px] leading-none font-semibold text-base-content" style={{ left: at.x + 7, top: at.y - 7, width: 24, height: 14 }}>×{passes}</span>
      )}
    </>
  )
}

type Placement = { position: Position; style?: CSSProperties }

// The first port leaves right, as the Flow reads; a branch's other way goes down, a timeout up.
function placement(node: FlowNode, port: Port, index: number, inset: number): Placement {
  if (shapeOf(node) === "switch") return { position: Position.Right, style: { top: rowTop(node, index) + ROW / 2 } }
  if (index === 0) return { position: Position.Right, style: { right: inset } }
  // Off the top centre, where its name would sit on the Node's own.
  if (port.kind === "timeout") return { position: Position.Top, style: { left: percent(TIMEOUT_AT) } }
  // Off the bottom centre, where a non-diamond node's loop-out handle sits.
  return { position: Position.Bottom, style: node.type === "decision" ? undefined : { left: percent(BRANCH_AT) } }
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

