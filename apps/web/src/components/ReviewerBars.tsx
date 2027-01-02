import type { ReviewerAgreement, ReviewerCounts } from "../lib/api.ts"
import { dollars } from "../lib/flowStats.ts"
import { formatRoute } from "../lib/route.ts"
import { NodeName } from "./NodeName.tsx"

// Below this many paired Runs a rate claims more than the sample knows, as fl0 scorecard prints it.
const SMALL_SAMPLE = 5

type Version = ReviewerCounts & { flowVersion: number }

// Left to right, so false approves are always the red block at the right end.
const SEGMENTS = [
  { key: "both-pass", label: "both ✓", swatch: "bg-success", count: (c: ReviewerCounts) => c.bothPass },
  { key: "both-fail", label: "both ✗", swatch: "bg-secondary", count: (c: ReviewerCounts) => c.bothFail },
  { key: "false-reject", label: "agent ✗ person ✓", swatch: "bg-warning", count: (c: ReviewerCounts) => c.falseRejects },
  { key: "false-approve", label: "false ✓", swatch: "bg-error", count: (c: ReviewerCounts) => c.falseApproves.length },
] as const

const rate = (count: number, of: number) => (of < SMALL_SAMPLE ? <>{count} <span className="text-base-content/50">of {of}</span></> : `${Math.round((count / of) * 100)}%`)
const pct = (c: ReviewerCounts) => Math.round((c.agreed / c.paired) * 100)

function Bar({ counts, when }: { counts: ReviewerCounts; when: "now" | "before" }) {
  return (
    <div data-bar={when} className={when === "now" ? "flex h-3.5 w-full overflow-hidden rounded-sm bg-base-300" : "mt-0.5 flex h-[5px] w-full overflow-hidden rounded-sm bg-base-300 opacity-45"}>
      {SEGMENTS.map(s => {
        const n = s.count(counts)
        return n ? <span key={s.key} data-segment={s.key} className={s.swatch} style={{ width: `${Math.round((n / counts.paired) * 100)}%` }} title={`${s.label}: ${n}`} /> : null
      })}
    </div>
  )
}

// The newest version a person has reviewed one of its PRs in, and the one before it, for the ghost bar and the change.
function versionsOf(r: ReviewerAgreement): [Version | undefined, Version | undefined] {
  const paired = r.byVersion.filter(v => v.paired)

  return [paired[0], paired[1]]
}

function Change({ now, before }: { now: Version; before?: Version }) {
  if (!before || now.paired < SMALL_SAMPLE || before.paired < SMALL_SAMPLE) return null
  const change = pct(now) - pct(before)
  if (!change) return null

  return <span className={change > 0 ? "text-success" : "text-error"} title={`against v${before.flowVersion}`}>{change > 0 ? "▲" : "▼"}{Math.abs(change)}%</span>
}

function FalseApproves({ runIds }: { runIds: string[] }) {
  if (!runIds.length) return <span className="text-base-content/50">0 false ✓</span>

  return (
    <details data-false-approves className="relative">
      <summary className="cursor-pointer list-none font-semibold text-error hover:underline">{runIds.length} false ✓ ↗</summary>
      <ul className="absolute right-0 z-10 mt-1 rounded-box border border-base-300 bg-base-100 p-2 shadow">
        {runIds.map(id => <li key={id}><a className="link link-primary font-mono" href={formatRoute({ page: "runs", runId: id })}>{id}</a></li>)}
      </ul>
    </details>
  )
}

function Reviewer({ r }: { r: ReviewerAgreement }) {
  const [now, before] = versionsOf(r)

  return (
    <li data-reviewer={r.nodeId} data-version={now?.flowVersion} className="grid grid-cols-[minmax(0,12em)_minmax(0,1fr)_auto] items-start gap-x-2.5 py-1">
      <span className={now ? "truncate" : "truncate opacity-50"} title={r.nodeId}><NodeName label={r.nodeId} type="agent" /></span>
      {now
        ? (
            <div className="min-w-0">
              <Bar counts={now} when="now" />
              {before && <Bar counts={before} when="before" />}
              <div className="mt-1 flex flex-wrap items-baseline justify-between gap-x-3 text-xs">
                <span className="tabular-nums">
                  <span className="text-base-content/50">v{now.flowVersion} · </span>
                  <b>{rate(now.agreed, now.paired)} agreed</b> <Change now={now} before={before} />
                  {" · "}✓ {now.bothPass + now.falseRejects ? rate(now.bothPass, now.bothPass + now.falseRejects) : "-"}
                  {" · "}✗ {now.bothFail + now.falseApproves.length ? rate(now.bothFail, now.bothFail + now.falseApproves.length) : "-"}
                </span>
                <FalseApproves runIds={now.falseApproves} />
              </div>
            </div>
          )
        : <span className="text-center text-xs text-base-content/60">⏳ no PR reviewed by a person yet</span>}
      <span className="text-right text-sm text-base-content/60 tabular-nums">{dollars((now ?? r).costPerRunUsd)}/Run</span>
    </li>
  )
}

// Each reviewer agent's verdicts against the person's first review of the PR, in the Cost by Node grid, so a reviewer that only adds cost shows.
export function ReviewerBars({ reviewers }: { reviewers: ReviewerAgreement[] }) {
  return (
    <div data-reviewers className="mb-4 text-sm">
      <ul className="mb-1 flex flex-wrap gap-x-3 text-xs text-base-content/60" aria-label="Legend">
        {SEGMENTS.map(s => <li key={s.key} className="flex items-center gap-1"><span className={`inline-block size-[9px] rounded-sm ${s.swatch}`} />{s.label}</li>)}
      </ul>
      <ul>{reviewers.map(r => <Reviewer key={r.nodeId} r={r} />)}</ul>
      <p className="text-xs text-base-content/50">Against the person's first review of each Run's PR. ✓ is how many PRs the person approved the agent approved too; ✗ how many they sent back it sent back too. The thin bar is the version before.</p>
    </div>
  )
}
