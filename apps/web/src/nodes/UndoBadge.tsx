import type { FlowNode } from "@fl0/graph"
import { Undo2 } from "lucide-react"

// On the top left corner like the Resume badge; zoomed out, app.css swaps the pill for the disc, the one corner mark a silhouette keeps.
export function UndoBadge({ node }: { node: FlowNode }) {
  if (node.type !== "store" || !node.undo) return null
  const title = `Undo: ${node.undo.op}`

  return (
    <span data-testid="undo-badge" title={title} aria-label={title} className="pointer-events-auto">
      <span className="undo-near absolute -top-2 left-2 z-10 flex h-4 items-center gap-0.5 rounded-full bg-node-store px-1.5 text-[10px] leading-none font-semibold whitespace-nowrap text-base-100">
        <Undo2 size={10} strokeWidth={2.5} aria-hidden />
        Undo
      </span>
      <span className="undo-far absolute -top-4 left-0 z-10 hidden h-[30px] w-[30px] items-center justify-center rounded-full bg-node-store text-lg leading-none font-bold text-base-100 ring-4 ring-base-100">↶</span>
    </span>
  )
}
