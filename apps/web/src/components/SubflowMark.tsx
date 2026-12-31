import { Workflow } from "lucide-react"

// The one mark for "Subflow", the subflow Node type's own icon, wherever the canvas shows one.
export function SubflowMark({ className = "size-4" }: { className?: string }) {
  return <Workflow data-subflow-mark className={`${className} shrink-0 text-node-subflow`} aria-hidden />
}
