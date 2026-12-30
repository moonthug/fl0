import { CircleCheck, CircleX, Clock, MessageSquare, Play, Plug, Scale, ShieldCheck, Signpost, Split, SquareTerminal, User, Workflow } from "lucide-react"
import { siClaude, siTelegram } from "simple-icons"
import type { CSSProperties } from "react"
import type { FlowNode, NodeType, OutputCatalog } from "@fl0/graph"

export type AdapterIcon = NonNullable<OutputCatalog[string]["icon"]>

const LUCIDE = { CircleCheck, CircleX, Clock, MessageSquare, Play, Plug, Scale, ShieldCheck, Signpost, Split, SquareTerminal, User, Workflow }
const BRANDS = { claude: siClaude, telegram: siTelegram }

export type IconDescriptor =
  | { kind: "lucide"; name: keyof typeof LUCIDE }
  | { kind: "brand"; name: keyof typeof BRANDS }
  | { kind: "adapter"; icon: AdapterIcon }

const DECISION = { expr: "Split", switch: "Signpost", judge: "Scale" } as const

const lucide = (name: keyof typeof LUCIDE): IconDescriptor => ({ kind: "lucide", name })

// An adapter's own icon from the catalog; an unknown, unset or icon-less adapter, or a catalog not yet loaded, gets the plug.
function adapterIcon(adapter: string | undefined, catalog: OutputCatalog | undefined): IconDescriptor {
  const icon = adapter ? catalog?.[adapter]?.icon : undefined

  return icon ? { kind: "adapter", icon } : lucide("Plug")
}

export function iconFor(node: FlowNode, catalog?: OutputCatalog): IconDescriptor {
  switch (node.type) {
    case "agent": return { kind: "brand", name: "claude" }
    case "trigger":
      if (node.source === "cron") return lucide("Clock")
      if (node.source === "manual") return lucide("Play")
      return adapterIcon(node.adapter, catalog)
    case "store": return adapterIcon(node.adapter, catalog)
    case "script": return lucide("SquareTerminal")
    case "gate": return lucide("ShieldCheck")
    case "decision": return lucide(DECISION[node.mode])
    case "human": return node.channels.some(c => c.type === "telegram") ? { kind: "brand", name: "telegram" } : lucide("User")
    case "subflow": return lucide("Workflow")
    case "end": return lucide(node.outcome === "failed" ? "CircleX" : "CircleCheck")
  }
}

const ICON_SIZE = 20

type Props = { node: FlowNode; catalog?: OutputCatalog; className?: string; size?: number; style?: CSSProperties; strokeWidth?: number }

// Hidden from assistive tech because the node's label or type name nearby is the accessible name; drawn in currentColor.
export function NodeIcon({ node, catalog, ...rest }: Props) {
  return <Glyph icon={iconFor(node, catalog)} {...rest} />
}

// Full class strings, so Tailwind sees them whole.
const CHIP_FILL: Record<NodeType, string> = {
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
// A line heavy enough to read dark on the hue at 16px.
const CHIP_STROKE = 2.3

type ChipProps = Pick<Props, "node" | "catalog" | "className" | "style"> & { size?: number; icon?: number; radius?: number; "data-testid"?: string }

// The Node's icon in the canvas colour on a square of its type's hue; a failed End's is the failure colour.
export function NodeChip({ node, catalog, size = 26, icon = 16, radius = 7, className, style, ...rest }: ChipProps) {
  const fill = node.type === "end" && node.outcome === "failed" ? "bg-[#ff6b4e]" : CHIP_FILL[node.type]
  const classes = [fill, "flex items-center justify-center text-[#111113]", className].filter(Boolean).join(" ")

  return (
    <span className={classes} style={{ width: size, height: size, borderRadius: radius, ...style }} {...rest}>
      <Glyph icon={iconFor(node, catalog)} size={icon} strokeWidth={CHIP_STROKE} />
    </span>
  )
}

// An adapter's icon by its name, for where there is no node to draw it for, such as a list of adapters.
export function AdapterGlyph({ adapter, catalog, ...rest }: Omit<Props, "node"> & { adapter: string }) {
  return <Glyph icon={adapterIcon(adapter, catalog)} {...rest} />
}

// The icon a trigger with this source is drawn with; "adapter" is the plug, as no adapter is named yet.
export function SourceGlyph({ source, ...rest }: Omit<Props, "node" | "catalog"> & { source: string }) {
  return <Glyph icon={lucide(source === "cron" ? "Clock" : source === "manual" ? "Play" : "Plug")} {...rest} />
}

// The LLM an agent node runs on; simple-icons has no OpenAI mark, so ChatGPT gets a chat bubble.
export function ProviderGlyph({ provider, ...rest }: Omit<Props, "node" | "catalog"> & { provider: string }) {
  return <Glyph icon={provider === "chatgpt" ? lucide("MessageSquare") : { kind: "brand", name: "claude" }} {...rest} />
}

function Glyph({ icon, className, size = ICON_SIZE, style, strokeWidth }: Omit<Props, "node" | "catalog"> & { icon: IconDescriptor }) {
  if (icon.kind === "lucide") {
    const Icon = LUCIDE[icon.name]
    return <Icon size={size} strokeWidth={strokeWidth} aria-hidden="true" className={className} style={style} />
  }
  const { viewBox, body } = icon.kind === "brand" ? { viewBox: "0 0 24 24", body: `<path d="${BRANDS[icon.name].path}"/>` } : icon.icon

  return (
    <svg
      width={size}
      height={size}
      viewBox={viewBox}
      fill="currentColor"
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
      className={className}
      style={style}
      // The markup is fl0's own: Simple Icons paths, or an adapter's icon from fl0's server code.
      dangerouslySetInnerHTML={{ __html: body }}
    />
  )
}
