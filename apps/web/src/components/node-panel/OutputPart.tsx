import { outputSchemaOf, type Flow, type FlowNode } from "@fl0/graph"
import { matchesSchema, retryText, type Attempt, type Outcome } from "../../lib/attempts.ts"
import { nodeIn, NodeName, NodeText } from "../NodeName.tsx"
import type { TypeParts } from "../NodePanel.tsx"

const BADGE: Record<Outcome["kind"], string> = {
  finished: "badge badge-success badge-soft",
  failed: "badge badge-error badge-soft",
  retrying: "badge badge-warning badge-soft",
  running: "badge badge-info badge-soft",
  waiting: "badge badge-warning badge-soft",
}

// How the attempt ended, where the Run went next, and what it gave back.
export function OutputPart({ attempt, node, flow, parts }: { attempt: Attempt; node?: FlowNode; flow?: Flow; parts: TypeParts }) {
  const { outcome } = attempt
  const next = outcome.port !== undefined ? flow?.edges.filter(e => e.from.node === node?.id && e.from.port === outcome.port) : undefined
  const schema = parts.schema && node ? outputSchemaOf(node) : undefined
  const exitCode = parts.exitCode && outcome.output && typeof outcome.output === "object" ? (outcome.output as { exitCode?: number }).exitCode : undefined
  const failure = outcome.kind === "failed" || outcome.kind === "retrying"

  return (
    <div className="flex flex-col gap-3 p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className={BADGE[outcome.kind]}>{outcome.kind}</span>
        {outcome.port !== undefined && <span>port <code className="font-mono">{outcome.port}</code></span>}
        {next?.map(e => {
          return <span key={e.id} className="flex items-center gap-1">→ <NodeName {...(nodeIn(flow)(e.to.node) ?? { label: e.to.node })} /></span>
        })}
        {exitCode !== undefined && <span className="font-mono">exit {exitCode}</span>}
        {outcome.costUsd !== undefined && <span className="ml-auto font-mono opacity-60">${outcome.costUsd.toFixed(2)}</span>}
      </div>
      {failure && (
        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
          {outcome.reason && <><dt className="opacity-60">why</dt><dd className="text-error"><NodeText text={outcome.reason} nodeOf={nodeIn(flow)} /></dd></>}
          {outcome.cause && <><dt className="opacity-60">cause</dt><dd className="font-mono">{outcome.cause}</dd></>}
          {node && <><dt className="opacity-60">retry</dt><dd>{retryText("retry" in node ? node.retry : undefined)}{outcome.kind === "retrying" ? ": it ran again" : ""}</dd></>}
        </dl>
      )}
      {!failure && outcome.reason && <p className="opacity-70">{outcome.reason}</p>}
      {outcome.output !== undefined && (
        <div>
          {schema && <SchemaVerdict ok={matchesSchema(outcome.output, schema)} />}
          <pre className="max-h-96 overflow-auto rounded-box bg-base-200 p-2 font-mono text-xs">{JSON.stringify(outcome.output, null, 2)}</pre>
        </div>
      )}
    </div>
  )
}

// Whether the output fits its schema, or that the panel can't tell for a schema asking more than it checks.
function SchemaVerdict({ ok }: { ok: boolean | undefined }) {
  if (ok === undefined) return <p className="mb-1 text-xs opacity-60">? schema not fully checked here</p>

  return ok ? <p className="mb-1 text-xs text-success">✓ matches its schema</p> : <p className="mb-1 text-xs text-error">✕ doesn't match its schema</p>
}
