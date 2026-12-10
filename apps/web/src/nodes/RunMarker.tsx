import { Handle, Position, type NodeProps } from "@xyflow/react"
import type { RunNode } from "../lib/toFlow.ts"

// Where the run's failure edge starts: taken once, when the run's budget is spent or a loop is used up.
export function RunMarker(_: NodeProps<RunNode>) {
  return (
    <div className="relative rounded-box border-2 border-dashed border-error px-3 py-1 text-xs text-error" title="Run stopped: its budget spent or a loop used up">
      run stopped
      <Handle type="source" position={Position.Right} />
    </div>
  )
}
