import { Handle, Position, type NodeProps } from "@xyflow/react"
import type { RunNode } from "../lib/toFlow.ts"

// Where the run's failure edge starts: taken once, when the run's budget is spent or a loop is used up.
export function RunMarker(_: NodeProps<RunNode>) {
  return (
    // A small solid pill, as only the failure and timeout edges are dashed, in the failure colour its edge is drawn in.
    <div className="relative rounded-full border border-solid border-[color:var(--state-fail)] bg-base-100 px-2 py-0.5 text-[11px] text-[color:var(--state-fail)]" title="Run stopped: its budget spent or a loop used up">
      run stopped
      <Handle type="source" position={Position.Right} />
    </div>
  )
}
