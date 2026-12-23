import { useState } from "react"
import type { LimitsInForce } from "../lib/api.ts"
import type { NodeLog } from "../lib/runLog.ts"
import { NodeLimits } from "./NodeLimits.tsx"
import { NodeLogView } from "./NodeLogView.tsx"

type Props = {
  nodeId: string
  attempts: NodeLog[]
  // Attempts of the current pass only, which is what the Node's maxAttempts caps.
  attemptsUsed: number
  // What the Node spent over every attempt, retried ones included.
  totalUsd: number
  // The Run's limits, when the Node has one of its own.
  limits?: LimitsInForce
  finished: boolean
  onLimitsChanged(): void
}

// What a Node did in a Run: its limits, then the newest attempt unless another is picked.
export function NodeLogDetail({ nodeId, attempts, attemptsUsed, totalUsd, limits, finished, onLimitsChanged }: Props) {
  const [pickedAttempt, setPickedAttempt] = useState<number>()
  const index = Math.min(pickedAttempt ?? attempts.length - 1, attempts.length - 1)

  return (
    <>
      {limits?.nodes[nodeId] && (
        <NodeLimits key={`${limits.runId}:${nodeId}`} runId={limits.runId} nodeId={nodeId} limits={limits.nodes[nodeId]} spentUsd={attempts.at(-1)?.costUsd ?? 0} totalUsd={totalUsd} attemptsUsed={attemptsUsed} finished={finished} onChanged={onLimitsChanged} />
      )}
      {attempts.length > 1 && (
        <div role="group" aria-label="Attempt" className="join">
          {attempts.map((attempt, i) => (
            <button
              key={i}
              type="button"
              className={i === index ? "join-item btn btn-xs btn-primary" : "join-item btn btn-xs btn-ghost"}
              title={attempt.status.kind}
              aria-pressed={i === index}
              onClick={() => setPickedAttempt(i)}
            >
              {i + 1}
            </button>
          ))}
        </div>
      )}
      {attempts.length
        ? <NodeLogView log={attempts[index]!} />
        : <p className="text-sm opacity-50">Not reached in this Run.</p>}
    </>
  )
}
