import { markdownBlocks, type Span } from "../lib/markdown.ts"
import type { NodeLog, NodeLogEntry, Tokens } from "../lib/runLog.ts"
import { formatRoute } from "../lib/route.ts"

// Shared with the Process tab, which draws child Runs the same way.
export const CHILD_BADGE = { running: "badge badge-info badge-xs", succeeded: "badge badge-success badge-xs", failed: "badge badge-error badge-xs", stopped: "badge badge-ghost badge-xs" }

// A subflow logs each child Run as it starts and as it ends: only its latest line is shown.
export function shownEntries(entries: NodeLogEntry[]): NodeLogEntry[] {
  return entries.filter((e, i) => e.kind !== "child" || !entries.slice(i + 1).some(later => later.kind === "child" && later.index === e.index))
}

const STATUS_BADGE = { running: "badge badge-info badge-sm", finished: "badge badge-success badge-sm", failed: "badge badge-error badge-sm", waiting: "badge badge-warning badge-sm" }

// One attempt of a Node in a Run: how it went, what it cost and what it logged; shared by the Inspector and the Runs page.
export function NodeLogView({ log }: { log: NodeLog }) {
  const { status } = log
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className={STATUS_BADGE[status.kind]}>{status.kind}</span>
        {status.kind === "failed" && <span className="text-error">{status.reason}</span>}
        {status.kind === "waiting" && <span className="opacity-70">until {new Date(status.until).toLocaleString()}</span>}
        {log.costUsd > 0 && <span className="opacity-70">${log.costUsd.toFixed(2)}</span>}
        {log.tokens ? <span className="opacity-70">{tokensText(log.tokens)}</span> : (log.ended || status.kind === "finished" || status.kind === "failed") && <span className="opacity-70">tokens —</span>}
      </div>
      {log.entries.length === 0
        ? <p className="text-sm opacity-60">Nothing logged.</p>
        : <div className="flex flex-col gap-2">{shownEntries(log.entries).map((entry, i) => <LogEntry key={i} entry={entry} />)}</div>}
    </>
  )
}

const tokensText = (t: Tokens) =>
  `in ${t.input.toLocaleString()} · out ${t.output.toLocaleString()} · cache read ${t.cacheRead.toLocaleString()} · cache write ${t.cacheWrite.toLocaleString()}`

export function LogEntry({ entry }: { entry: NodeLogEntry }) {
  switch (entry.kind) {
    case "text":
      return <Markdown text={entry.text} />
    case "tool":
      return (
        <details className="group text-xs">
          <summary className="flex cursor-pointer list-none items-center gap-1 font-mono font-semibold [&::-webkit-details-marker]:hidden">
            <span className="inline-block group-open:rotate-90">▸</span>{entry.tool}
          </summary>
          <pre className="bg-base-200 rounded-box mt-1 overflow-x-auto p-2 whitespace-pre-wrap break-all">{entry.input}</pre>
        </details>
      )
    case "tool-result":
      return (
        <div className="text-xs">
          <span className={entry.error ? "font-mono text-error" : "font-mono opacity-60"}>{entry.error ? "✗" : "↳"} {entry.tool ?? "result"}</span>
          {entry.text.trim()
            ? <pre className={entry.error ? "bg-error/10 rounded-box mt-1 max-h-48 overflow-auto p-2 whitespace-pre-wrap break-all" : "bg-base-200 rounded-box mt-1 max-h-48 overflow-auto p-2 whitespace-pre-wrap break-all"}>{entry.text}</pre>
            : <span className="ml-2 italic opacity-50">(no output)</span>}
        </div>
      )
    case "child":
      return (
        <div className="flex items-center gap-2 text-xs">
          <span className="font-mono opacity-70">item {entry.index + 1} of {entry.total}</span>
          <span className={CHILD_BADGE[entry.status]}>{entry.status}</span>
          <a className="link link-hover font-mono" href={formatRoute({ page: "runs", runId: entry.runId })}>Open its Run →</a>
        </div>
      )
    case "output":
      return <pre className={entry.stream === "stderr" ? "font-mono text-xs whitespace-pre-wrap break-all text-error" : "font-mono text-xs whitespace-pre-wrap break-all"}>{entry.text}</pre>
  }
}

// Agents answer in markdown; render its common parts rather than show the raw syntax.
export function Markdown({ text }: { text: string }) {
  return (
    <div className="flex flex-col gap-2 text-sm">
      {markdownBlocks(text).map((block, i) => {
        switch (block.kind) {
          case "para":
            return <p key={i} className="whitespace-pre-wrap"><Spans spans={block.spans} /></p>
          case "heading":
            return <p key={i} className="font-semibold"><Spans spans={block.spans} /></p>
          case "list":
            return block.ordered
              ? <ol key={i} className="list-decimal pl-5">{block.items.map((item, j) => <li key={j}><Spans spans={item} /></li>)}</ol>
              : <ul key={i} className="list-disc pl-5">{block.items.map((item, j) => <li key={j}><Spans spans={item} /></li>)}</ul>
          case "code":
            return <pre key={i} className="bg-base-200 rounded-box overflow-x-auto p-2 font-mono text-xs">{block.text}</pre>
        }
      })}
    </div>
  )
}

export function Spans({ spans }: { spans: Span[] }) {
  return spans.map((span, i) => {
    if (span.kind === "strong") return <strong key={i}>{span.text}</strong>
    if (span.kind === "em") return <em key={i}>{span.text}</em>
    if (span.kind === "code") return <code key={i} className="bg-base-200 rounded px-1 font-mono text-xs">{span.text}</code>
    // markdownSpans keeps only http, https and mailto links.
    if (span.kind === "link") return <a key={i} href={span.href} target="_blank" rel="noopener noreferrer" className="link link-primary">{span.text}</a>
    return <span key={i}>{span.text}</span>
  })
}
