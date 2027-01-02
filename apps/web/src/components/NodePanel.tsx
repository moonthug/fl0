import type { Flow } from "@fl0/graph"
import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react"
import { nodeLink } from "../lib/route.ts"
import { useAttemptLog } from "../lib/useAttemptLog.ts"
import { asTranscript, fetchAttempts, firstPart, processRows, type Attempt, type Outcome, type Part } from "../lib/attempts.ts"
import { nodeIn } from "./NodeName.tsx"
import { TypeChip } from "./TypeChip.tsx"
import { typeName } from "../nodes/typeName.ts"
import { InputPart } from "./node-panel/InputPart.tsx"
import { OutputPart } from "./node-panel/OutputPart.tsx"
import { ProcessPart } from "./node-panel/ProcessPart.tsx"
import { SubflowProcess } from "./node-panel/SubflowProcess.tsx"

// What each part holds per Node type, after the design's table; a type leaves out what it doesn't record.
export type TypeParts = { tokens?: boolean; exitCode?: boolean; schema?: boolean; instant?: boolean; process: string }
const BY_TYPE: Record<string, TypeParts> = {
  agent: { tokens: true, schema: true, process: "No messages or tool calls yet." },
  script: { exitCode: true, schema: true, process: "No stdout or stderr yet." },
  gate: { exitCode: true, schema: true, process: "No stdout or stderr yet." },
  store: { schema: true, process: "No calls logged." },
  decision: { instant: true, process: "Instant: a Decision reads its rule and goes." },
  human: { process: "Nothing logged yet." },
}
// What a type's Process shows, for drawing a child Run's step as its own Node's Process is.
export const partsOf = (type: string) => BY_TYPE[type] ?? OTHER
const OTHER: TypeParts = { process: "Nothing logged." }

const PARTS: { part: Part; label: string; glyph: string }[] = [
  { part: "input", label: "Input", glyph: "⇥" },
  { part: "process", label: "Process", glyph: "⋯" },
  { part: "output", label: "Output", glyph: "⇤" },
]

const CHIP: Record<Outcome["kind"], string> = { finished: "✓", failed: "✕", retrying: "✕", running: "●", waiting: "…" }

type Props = {
  runId: string
  nodeId: string
  label: string
  type: string
  flow?: Flow
  // Whether the Run is still going, so a running attempt's Process follows its newest line.
  live?: boolean
  // Changes when the Node logs or moves on, so its attempts are read again.
  version?: number
  // The attempt and part to open on, as a link names them; a missing attempt falls back to the latest.
  attempt?: number
  part?: Part
  // A part picked here, and the attempt when one was picked or linked to; without one the panel follows the latest.
  onShown?(attempt: number | undefined, part: Part): void
  // Under a row that already names the Node and the attempt, the panel leaves both out.
  bare?: boolean
  // Offers a link to the attempt and part shown, where the page has an address for it.
  linkable?: boolean
  // Shown under the Output part, such as Compare's diff against the other Run.
  outputExtra?: ReactNode
  // Opens another Node's row at its Output, from a value traced to it in the Input.
  onTrace?(nodeId: string): void
  // Whether that Node has a row to open.
  canTrace?(nodeId: string): boolean
  // The Run's trigger payload, for links from trigger.* values.
  trigger?: unknown
}

// A Node's attempts in a Run, one at a time, as Input, Process and Output (design node-attempt, layout i · Tabs).
export function NodePanel({ runId, nodeId, label, type, flow, live = false, version = 0, attempt: wanted, part: given, onShown, bare = false, linkable = false, outputExtra, onTrace, canTrace, trigger }: Props) {
  const [attempts, setAttempts] = useState<Attempt[]>()
  const [error, setError] = useState<string>()
  // The attempt picked here, by number; until then the one asked for, else the latest.
  const [picked, setPicked] = useState<number>()
  // The part shown, picked once per attempt, so a Node finishing doesn't move the reader off it.
  const [shown, setShown] = useState<{ attempt: number; part: Part }>()
  const [copied, setCopied] = useState<"done" | "failed">()
  const [linked, setLinked] = useState<"done" | "failed">()
  // An attempt or part asked for afresh, by a link or the panel beside this one, replaces what was picked here.
  const [asked, setAsked] = useState({ wanted, given })
  if (asked.wanted !== wanted || asked.given !== given) {
    if (asked.wanted !== wanted) setPicked(undefined)
    if (given && asked.given !== given) setShown(s => s && { ...s, part: given })
    setAsked({ wanted, given })
  }
  // Bumped by retry, to read the attempts again after a failed read.
  const [again, setAgain] = useState(0)

  useEffect(() => {
    let gone = false
    fetchAttempts(runId, nodeId).then(
      a => { if (!gone) { setAttempts(a); setError(undefined) } },
      (e: Error) => { if (!gone) setError(e.message) },
    )

    return () => { gone = true }
  }, [runId, nodeId, version, again])

  const found = attempts?.findIndex(a => a.attempt === (picked ?? wanted)) ?? -1
  const index = attempts ? (found >= 0 ? found : attempts.length - 1) : -1
  const attempt = attempts?.[index]
  const following = live && (attempt?.outcome.kind === "running" || attempt?.outcome.kind === "waiting")
  const log = useAttemptLog(runId, nodeId, attempt, following)

  const failure = error && (
    <p role="alert" className="flex items-center gap-2 px-3 py-1 text-sm text-error">
      ✕ {error}
      <button type="button" className="btn btn-ghost btn-xs" onClick={() => setAgain(n => n + 1)}>retry</button>
    </p>
  )
  if (!attempts && failure) return failure
  if (!attempts) return <p className="text-sm opacity-50">Loading…</p>
  if (!attempt) return <p className="text-sm opacity-50">Not reached in this Run.</p>

  // The part asked for holds on whichever attempt shows, so a link's part isn't lost to the attempt's own first part.
  const opening = given ?? firstPart(attempt)
  if (shown?.attempt !== attempt.attempt) setShown({ attempt: attempt.attempt, part: opening })
  const part = shown?.attempt === attempt.attempt ? shown.part : opening
  const show = (a: Attempt, p: Part) => {
    setPicked(a.attempt)
    setShown({ attempt: a.attempt, part: p })
    onShown?.(a.attempt, p)
  }
  // A part leaves the attempt as it was, so one followed as the latest still gives way to a retry.
  const setTab = (p: Part) => {
    setShown({ attempt: attempt.attempt, part: p })
    onShown?.(picked ?? (found >= 0 ? wanted : undefined), p)
  }
  const node = flow?.nodes.find(n => n.id === nodeId)
  const parts = BY_TYPE[type] ?? OTHER
  const budgetUsd = node && "budgetUsd" in node && typeof node.budgetUsd === "number" ? node.budgetUsd : undefined

  // The Process copies its whole log, read to the end first, and says done only once the clipboard took it.
  const copy = async () => {
    try {
      const text = part === "process"
        ? asTranscript(processRows(await log.readAll()), attempt.startedAt)
        : JSON.stringify(part === "input" ? attempt.input ?? null : attempt.outcome, null, 2)
      if (!navigator.clipboard) throw new Error("no clipboard")
      await navigator.clipboard.writeText(text)
      setCopied("done")
    } catch {
      setCopied("failed")
    }
    setTimeout(() => setCopied(undefined), 1500)
  }
  const copyLink = async () => {
    try {
      if (!navigator.clipboard) throw new Error("no clipboard")
      await navigator.clipboard.writeText(`${location.origin}${location.pathname}${nodeLink(runId, nodeId, attempt.attempt, part)}`)
      setLinked("done")
    } catch {
      setLinked("failed")
    }
    setTimeout(() => setLinked(undefined), 1500)
  }
  const onKey = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest("input, textarea, select") || e.metaKey || e.ctrlKey || e.altKey) return
    const next = PARTS[Number(e.key) - 1]
    if (next) setTab(next.part)
  }

  return (
    <section data-node-panel tabIndex={0} onKeyDown={onKey} aria-label={`${label}, attempt ${attempt.attempt}`} className="rounded-box border border-base-300 bg-base-100 outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
      <header className="flex flex-wrap items-center gap-3 border-b border-base-300 px-3 py-2">
        {!bare && <><TypeChip type={type} /><span className="font-semibold">{label}</span><span className="text-sm opacity-60">{typeName(type)}</span></>}
        {!bare && attempts.length > 1 && (
          <div role="group" aria-label="Attempt" className="join">
            {attempts.map((a, i) => (
              <button
                key={a.attempt}
                type="button"
                title={`attempt ${a.attempt}: ${a.outcome.kind}`}
                aria-pressed={i === index}
                className={i === index ? CHIP_ON[a.outcome.kind] : CHIP_OFF[a.outcome.kind]}
                onClick={() => show(a, firstPart(a))}
              >
                {`${CHIP[a.outcome.kind]} ${a.attempt}`}
              </button>
            ))}
          </div>
        )}
        {linkable && <button type="button" className="btn btn-ghost btn-xs" title="Copy a link to this attempt and part" onClick={() => void copyLink()}>{linked === "done" ? "copy link ✓" : linked === "failed" ? "copy link ✕" : "copy link"}</button>}
        <div role="tablist" className="tabs tabs-box tabs-sm">
          {PARTS.map(p => (
            <button key={p.part} type="button" role="tab" aria-selected={p.part === part} className={p.part === part ? "tab tab-active gap-1" : "tab gap-1"} onClick={() => setTab(p.part)}>
              <span aria-hidden>{p.glyph}</span> {p.label}
              {p.part === "process" && <span className="text-xs opacity-60">{processRows(log.entries).length}</span>}
            </button>
          ))}
        </div>
        <span className="ml-auto font-mono text-xs opacity-50" title="Keys 1, 2 and 3 switch parts">1 · 2 · 3</span>
        <button type="button" className="btn btn-sm" onClick={() => void copy()}>{copied === "done" ? "copy ✓" : copied === "failed" ? "copy ✕" : "copy"}</button>
      </header>
      {failure}
      <div role="tabpanel" aria-label={PARTS.find(p => p.part === part)!.label}>
        {part === "input" && <InputPart attempt={attempt} previous={attempts[index - 1]} onTrace={onTrace} canTrace={canTrace} trigger={trigger} nodeOf={nodeIn(flow)} />}
        {part === "process" && type === "subflow" && <SubflowProcess key={`${index}:${attempt.attempt}`} entries={log.entries} hasMore={log.hasMore} readAll={log.readAll} concurrency={node && "concurrency" in node && typeof node.concurrency === "number" ? node.concurrency : undefined} />}
        {part === "process" && type !== "subflow" && <ProcessPart key={`${index}:${attempt.attempt}`} nodeId={nodeId} attempt={attempt} entries={log.entries} hasMore={log.hasMore} onLoadMore={log.loadMore} error={log.error} onRetry={log.retry} following={following} parts={parts} budgetUsd={budgetUsd} />}
        {part === "output" && <OutputPart attempt={attempt} node={node} flow={flow} parts={parts} />}
        {part === "output" && outputExtra}
      </div>
    </section>
  )
}

const CHIP_ON: Record<Outcome["kind"], string> = {
  finished: "join-item btn btn-xs btn-active text-success",
  failed: "join-item btn btn-xs btn-active text-error",
  retrying: "join-item btn btn-xs btn-active text-error",
  running: "join-item btn btn-xs btn-active text-info",
  waiting: "join-item btn btn-xs btn-active text-warning",
}
const CHIP_OFF: Record<Outcome["kind"], string> = {
  finished: "join-item btn btn-xs btn-ghost text-success",
  failed: "join-item btn btn-xs btn-ghost text-error",
  retrying: "join-item btn btn-xs btn-ghost text-error",
  running: "join-item btn btn-xs btn-ghost text-info",
  waiting: "join-item btn btn-xs btn-ghost text-warning",
}
