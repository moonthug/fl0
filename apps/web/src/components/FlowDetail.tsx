import type { OutputCatalog } from "@fl0/graph"
import { ArrowRight } from "lucide-react"
import { useEffect, useState, type ReactNode } from "react"
import { api, type FlowEntry, type FlowStats } from "../lib/api.ts"
import { bestVersion, cacheRate, comparedWith, delta, dollars, formatTokens, percent, perRun, ratingOf, shortTime, successRate, wastedShare, type Delta, type Rating } from "../lib/flowStats.ts"
import { formatRoute, type Period } from "../lib/route.ts"
import { TYPE_FILL } from "../nodes/typeFill.ts"
import { ClosePanelButton } from "./ClosePanelButton.tsx"
import { FlowIcon } from "./Logo.tsx"
import { FlowQueue } from "./FlowQueue.tsx"
import { FlowTrendChart } from "./FlowTrendChart.tsx"
import { NodeName, NodeText } from "./NodeName.tsx"
import { StartRunButton } from "./StartRunButton.tsx"
import { WeekOnWeek } from "./WeekOnWeek.tsx"

const RATE_TEXT: Record<Rating, string> = { good: "text-success", fair: "text-warning", poor: "text-error" }

// In the order the bar draws them; full class strings, so Tailwind sees them whole.
const STATUSES = [
  { status: "succeeded", fill: "bg-success" },
  { status: "failed", fill: "bg-error" },
  { status: "stopped", fill: "bg-node-gate" },
  { status: "stuck", fill: "bg-node-human" },
  { status: "waiting", fill: "bg-warning" },
  { status: "running", fill: "bg-primary" },
] as const

const PERIOD_TEXT: Record<Period, string> = { 7: "in the last 7 days", 30: "in the last 30 days", all: "yet" }

// Past this share, the money lost to Runs that failed takes the error colour.
const WASTED_HIGH = 0.3
// The Nodes given a bar of their own; the rest are added together.
const TOP_NODES = 8

// The Flows page's panel: the picked Flow's figures over the period.
export function FlowDetail({ flow, days, outputs, onClose }: { flow: FlowStats; days: Period; outputs?: OutputCatalog; onClose(): void }) {
  const entry = useFlowEntry(flow.id, flow.version)

  return (
    <section aria-label={flow.name} className="p-[18px]">
      <Heading flow={flow} entry={entry} onClose={onClose} />
      <FlowQueue flowId={flow.id} />
      {flow.runs ? <Figures flow={flow} days={days} /> : <NoRuns flow={flow} entry={entry} days={days} outputs={outputs} />}
    </section>
  )
}

// The Flow's own file, for what the stats leave out: its size, its budget and what its trigger takes.
function useFlowEntry(id: string, version: number): FlowEntry | undefined {
  const [entry, setEntry] = useState<FlowEntry>()

  useEffect(() => {
    let live = true
    // Without the file the heading only says less.
    api.flow(id).then(e => live && setEntry(e)).catch(() => {})

    return () => { live = false }
  }, [id, version])

  return entry?.id === id ? entry : undefined
}

function Heading({ flow, entry, onClose }: { flow: FlowStats; entry?: FlowEntry; onClose(): void }) {
  const file = entry?.ok ? entry.flow : undefined
  const budget = file?.policy?.budgetUsd
  const facts = [
    flow.id,
    `v${flow.version}`,
    file && `${file.nodes.length} ${file.nodes.length === 1 ? "Node" : "Nodes"}`,
    budget !== undefined && `budget $${budget.toFixed(2)} a Run`,
  ].filter(Boolean)

  return (
    <div className="mb-3.5 flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <h2 className="flex items-center gap-2 text-[22px] leading-normal font-bold"><FlowIcon size={24} className="shrink-0" />{flow.name}</h2>
        <p className="text-[13px] text-base-content/60">{facts.join(" · ")} · {flow.enabled ? "on" : <b className="text-node-gate">off</b>}</p>
      </div>
      <a className="btn btn-primary px-3.5" href={formatRoute({ page: "editor", flowId: flow.id })}>Open in Editor<ArrowRight className="size-3.5" aria-hidden /></a>
      <a className="btn border-base-300 bg-base-300 px-3.5" href={formatRoute({ page: "runs", filter: { flow: flow.id } })}>Runs</a>
      <ClosePanelButton onClose={onClose} />
    </div>
  )
}

function NoRuns({ flow, entry, days, outputs }: { flow: FlowStats; entry?: FlowEntry; days: Period; outputs?: OutputCatalog }) {
  return (
    <div className="flex flex-col items-center gap-3 px-2.5 py-10 text-base-content/60">
      {flow.lastRunAt ? `No Runs ${PERIOD_TEXT[days]}.` : "Never run."}
      {entry?.ok && <StartRunButton flow={entry.flow} outputs={outputs} className="btn btn-primary" />}
    </div>
  )
}

function Figures({ flow, days }: { flow: FlowStats; days: Period }) {
  const rate = successRate(flow)
  const wasted = wastedShare(flow)
  const { total, avg, perSuccess } = flow.costUsd

  return (
    <>
      <dl data-figures className="mb-4 grid grid-cols-3 gap-2">
        <Figure value={flow.runs.toLocaleString("en-US")} label={flow.runs === 1 ? "Run" : "Runs"} />
        <Figure value={percent(rate)} label="succeeded" className={rate === null ? undefined : RATE_TEXT[ratingOf(rate)]} />
        <Figure value={shortTime(flow.timeSec.median)} label={`median · p90 ${shortTime(flow.timeSec.p90)}`} />
        <Figure value={dollars(total)} label={`spent · ${dollars(avg)} a Run`} />
        <Figure value={dollars(perSuccess)} label="per success" />
        <Figure value={percent(wasted)} label="spent on Runs that failed" className={wasted > WASTED_HIGH ? "text-error" : undefined} />
      </dl>

      {flow.daily.length > 1 && <FlowTrendChart daily={flow.daily} versions={flow.versions} />}
      <WeekOnWeek last={flow.weekOnWeek.last} prior={flow.weekOnWeek.prior} />
      <div className="mb-4 grid gap-2 sm:grid-cols-2">
        <TokenFigures flow={flow} />
        <Headroom flow={flow} />
      </div>

      <Endings flow={flow} />
      <Versions flow={flow} />
      <Money flow={flow} />
      <Reasons flow={flow} days={days} />

      {flow.reworkRuns > 0 && <p className="text-[13px] text-base-content/60">{flow.reworkRuns} of {flow.runs} Runs went round a loop at least once.</p>}
    </>
  )
}

// The label comes first in the list's own order, as a definition list needs, and is drawn under its figure.
function Figure({ value, label, className = "" }: { value: string; label: string; className?: string }) {
  return (
    <div className="flex flex-col-reverse justify-end rounded-box border border-base-300 bg-base-100 px-3 py-2.5">
      <dt className="text-[13px] text-base-content/60">{label}</dt>
      <dd className={`text-[22px] leading-tight font-bold tabular-nums ${className}`}>{value}</dd>
    </div>
  )
}

// Small figures in one box: the label under its figure, as in Figure.
function MiniFigures({ title, children, ...data }: { title: string; children: ReactNode; [data: `data-${string}`]: boolean }) {
  return (
    <div className="rounded-box border border-base-300 bg-base-100 px-3 py-2.5">
      <h3 className="mb-1.5 text-[13px] font-semibold text-base-content/60">{title}</h3>
      <dl {...data} className="grid grid-cols-3 gap-2">{children}</dl>
    </div>
  )
}

function Mini({ value, label }: { value: string; label: string }) {
  return (
    <div className="flex flex-col-reverse justify-end">
      <dt className="text-xs text-base-content/60">{label}</dt>
      <dd className="text-[17px] leading-tight font-bold tabular-nums">{value}</dd>
    </div>
  )
}

// Old Runs recorded no tokens, so these read "—" rather than zero until one has.
function TokenFigures({ flow }: { flow: FlowStats }) {
  const { tokens } = flow

  return (
    <MiniFigures title={tokens ? `Tokens, over ${tokens.runs} ${tokens.runs === 1 ? "Run" : "Runs"} that recorded them` : "Tokens"} data-tokens>
      <Mini value={formatTokens(perRun(tokens, "input"))} label="input a Run" />
      <Mini value={formatTokens(perRun(tokens, "output"))} label="output a Run" />
      <Mini value={cacheRate(tokens)} label="cache hit rate" />
    </MiniFigures>
  )
}

function Headroom({ flow }: { flow: FlowStats }) {
  const { budget } = flow
  if (!budget) return null

  return (
    <div data-budget className="rounded-box border border-base-300 bg-base-100 px-3 py-2.5">
      <h3 className="mb-1.5 text-[13px] font-semibold text-base-content/60">Budget headroom</h3>
      <div className="mb-1.5 flex h-2.5 overflow-hidden rounded-full bg-base-300" aria-hidden>
        <span className={budget.medianUsedPct >= 80 ? "bg-warning" : "bg-success"} style={{ width: `${Math.min(100, budget.medianUsedPct)}%` }} />
      </div>
      <p className="text-sm tabular-nums">
        Median Run uses <b>{budget.medianUsedPct}%</b>, the most {budget.maxUsedPct}%.{" "}
        <span className={budget.hit ? "text-error" : "text-base-content/60"}>{budget.hit} of {budget.runsWithBudget} hit budget</span>
      </p>
    </div>
  )
}

function Heading3({ children }: { children: ReactNode }) {
  return <h3 className="mb-2 text-[17px] font-bold">{children}</h3>
}

function Endings({ flow }: { flow: FlowStats }) {
  const ends = STATUSES.filter(e => flow.byStatus[e.status] > 0)

  return (
    <>
      <Heading3>How Runs end</Heading3>
      <div data-ends className="mb-1.5 flex h-3.5 overflow-hidden rounded-full bg-base-300" aria-hidden>
        {ends.map(e => <span key={e.status} className={e.fill} style={{ width: `${(flow.byStatus[e.status] / flow.runs) * 100}%` }} title={`${e.status}: ${flow.byStatus[e.status]}`} />)}
      </div>
      <ul className="mb-4 flex flex-wrap gap-x-3.5 gap-y-1 text-[13px] text-base-content/60">
        {ends.map(e => <li key={e.status} className="flex items-center gap-1.5"><span className={`size-[9px] rounded-xs ${e.fill}`} aria-hidden />{flow.byStatus[e.status]} {e.status}</li>)}
      </ul>
    </>
  )
}

const TH = "px-2 py-1.5 font-semibold text-base-content/60"
const TD = "px-2 py-1.5 whitespace-nowrap"

function Versions({ flow }: { flow: FlowStats }) {
  const best = bestVersion(flow.versions)

  return (
    <>
      <Heading3>By version</Heading3>
      <div className="overflow-x-auto">
        <table data-versions className="w-full border-collapse text-sm tabular-nums">
          <thead>
            <tr className="border-b border-base-300">
              <th scope="col" className={`${TH} text-left`}>Version</th>
              <th scope="col" className={`${TH} text-right`}>Runs</th>
              <th scope="col" className={`${TH} text-right`}>Success</th>
              <th scope="col" className={`${TH} text-right`}>Median</th>
              <th scope="col" className={`${TH} text-right`}>Avg cost</th>
            </tr>
          </thead>
          <tbody>
            {flow.versions.map((v, i) => {
              const before = comparedWith(flow.versions, i)

              return (
                <tr key={v.version} className="border-b border-base-300">
                  <td className={TD}>
                    v{v.version}
                    {v.version === best && <span className="ml-1 rounded-full bg-success/15 px-2 py-0.5 text-xs font-semibold text-success">best</span>}
                    {v.version === flow.version && <span className="ml-1 rounded-full bg-primary/20 px-2 py-0.5 text-xs font-semibold text-primary">live</span>}
                  </td>
                  <td className={`${TD} text-right`}>{v.runs}</td>
                  <td className={`${TD} text-right`}>{percent(v.successRate)}<Change change={before && delta(v.successRate, before.successRate, false)} /></td>
                  <td className={`${TD} text-right`}>{shortTime(v.medianSec)}<Change change={before && delta(v.medianSec, before.medianSec, true)} /></td>
                  <td className={`${TD} text-right`}>{dollars(v.avgCostUsd)}<Change change={before && delta(v.avgCostUsd, before.avgCostUsd, true)} /></td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-1.5 mb-4 text-[13px] text-base-content/60">▲▼ against the last version with 5 Runs or more; red is worse. "Best" needs 5 Runs too.</p>
    </>
  )
}

function Change({ change }: { change?: Delta }) {
  if (!change) return null

  return <span data-delta={change.better ? "better" : "worse"} className={change.better ? "ml-1 text-xs text-success" : "ml-1 text-xs text-error"}>{change.up ? "▲" : "▼"}{change.text}</span>
}

const BARS = "mb-4 grid grid-cols-[minmax(0,8.5em)_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-1.5 text-sm"

function Money({ flow }: { flow: FlowStats }) {
  const paid = flow.nodes.filter(n => n.costUsd > 0)
  if (!paid.length) return null
  const rest = paid.slice(TOP_NODES)
  const restUsd = rest.reduce((sum, n) => sum + n.costUsd, 0)
  const most = paid[0]!.costUsd

  return (
    <>
      <Heading3>Where the money goes</Heading3>
      <ul data-money className={BARS}>
        {paid.slice(0, TOP_NODES).map(n => <Bar key={n.id} label={<NodeName label={n.id} type={n.type} />} title={n.id} share={n.costUsd / most} fill={TYPE_FILL[n.type] ?? "bg-base-content/40"} value={dollars(n.costUsd)} />)}
        {rest.length > 0 && <Bar label={`${rest.length} more`} title={`${rest.length} more`} share={restUsd / most} fill="bg-base-content/40" value={dollars(restUsd)} />}
      </ul>
    </>
  )
}

function Reasons({ flow, days }: { flow: FlowStats; days: Period }) {
  if (!flow.endings.length) return null
  const most = Math.max(...flow.endings.map(e => e.runs))

  return (
    <>
      <Heading3>Why Runs don't succeed</Heading3>
      <ul data-reasons className={BARS}>
        {flow.endings.map(e => (
          <Bar key={e.reason} label={<NodeText text={e.reason} nodeOf={id => flow.nodes.find(n => n.id === id) && { label: id, type: flow.nodes.find(n => n.id === id)!.type }} />} title={e.reason} share={e.runs / most} fill="bg-error" value={String(e.runs)} href={formatRoute({ page: "runs", filter: { flow: flow.id, ending: e.reason, days } })} />
        ))}
      </ul>
    </>
  )
}

function Bar({ label, title, share, fill, value, href }: { label: ReactNode; title: string; share: number; fill: string; value: string; href?: string }) {
  return (
    <li className="contents">
      {href
        ? <a className="break-words first-letter:uppercase hover:underline" href={href} title="Show these Runs">{label}</a>
        : <span className="truncate" title={title}>{label}</span>}
      <span className={`block h-2.5 rounded-[3px] ${fill}`} style={{ width: `${Math.min(1, share) * 100}%` }} aria-hidden />
      <span className="text-right text-base-content/60 tabular-nums">{value}</span>
    </li>
  )
}
