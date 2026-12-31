import { Handle, Position, type NodeProps } from "@xyflow/react"
import type { OutputsNode } from "../lib/toFlow.ts"
import { SubflowMark } from "../components/SubflowMark.tsx"

// What a Subflow gives back to its parent's subflow Node; a click opens the Flow panel, where they are edited.
export function OutputsCard({ data: { outputs } }: NodeProps<OutputsNode>) {
  return (
    <div data-outputs-card className="min-w-36 cursor-pointer rounded-lg border border-node-subflow/70 bg-base-200 px-3 py-2 text-[13px]" title="Edit the outputs in the Flow panel">
      <Handle type="target" position={Position.Left} isConnectable={false} className="opacity-0" />
      <h3 className="flex items-center gap-1.5 font-semibold"><SubflowMark className="size-3.5" />Outputs</h3>
      <ul className="mt-1 flex flex-col gap-0.5 font-mono text-xs">
        {outputs.length ? outputs.map(o => <li key={o.key}>{o.key}<span className="opacity-60">: {o.type}</span></li>) : <li className="font-sans opacity-60">none yet</li>}
      </ul>
    </div>
  )
}
