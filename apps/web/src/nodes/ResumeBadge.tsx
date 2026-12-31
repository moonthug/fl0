import type { FlowNode } from "@fl0/graph"
import { History } from "lucide-react"
import { useResuming } from "../lib/resuming.tsx"

// On the top left corner, as a Run's status and a diff's mark take the right.
// Marks an agent that keeps its conversation between visits, or a subflow with such agents, counted when there are several.
export function ResumeBadge({ node }: { node: FlowNode }) {
  const agents = useResuming(node)
  if (!agents.length) return null
  const title = node.type === "agent" ? "Resumes its session each time it runs again" : `Resumes its session each time this runs again: ${agents.join(", ")}`

  return (
    <span data-testid="resume-badge" title={title} className="resume-badge pointer-events-auto absolute -top-2 left-2 z-10 flex h-4 items-center gap-0.5 rounded-full bg-node-agent px-1.5 text-[10px] leading-none font-semibold whitespace-nowrap text-base-100">
      <History size={10} strokeWidth={2.5} aria-hidden />
      Resume{agents.length > 1 && ` ×${agents.length}`}
    </span>
  )
}
