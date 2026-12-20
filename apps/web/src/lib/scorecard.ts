import type { ScorecardRow } from "./api.ts"
import type { VersionRef, VersionRow } from "./versions.ts"

// Every count summed; a median can't be, so the newest member's cost stands for the lot.
export function merge(rows: ScorecardRow[]): ScorecardRow | undefined {
  if (rows.length <= 1) return rows[0]
  const newest = rows.toSorted((a, b) => b.flowVersion - a.flowVersion)[0]!
  const endings = new Map<string, number>()
  for (const row of rows) for (const e of row.endings) endings.set(e.nodeId, (endings.get(e.nodeId) ?? 0) + e.runs)
  const sum = <T extends Record<string, number>>(pick: (row: ScorecardRow) => T): T =>
    rows.map(pick).reduce((total, next) => Object.fromEntries(Object.keys(next).map(k => [k, (total[k] ?? 0) + next[k]!])) as T)

  return {
    ...newest,
    runs: rows.reduce((total, row) => total + row.runs, 0),
    statuses: sum(row => row.statuses),
    endings: [...endings].map(([nodeId, runs]) => ({ nodeId, runs })).toSorted((a, b) => b.runs - a.runs),
    prs: sum(row => row.prs),
  }
}

// A version's row on its graph, with Runs from before Runs named their graph counted under their version too.
export function rowFor(rows: ScorecardRow[], ref: VersionRef): ScorecardRow | undefined {
  return merge(rows.filter(r => r.flowVersion === ref.version && (r.flowHash === undefined || r.flowHash === ref.hash)))
}

// With merged on, a version's Runs are added to those of every version with the same graph (≡).
export function outcomeOf(rows: ScorecardRow[], versions: VersionRow[], ref: VersionRef, merged: boolean): ScorecardRow | undefined {
  if (!merged || !ref.hash) return rowFor(rows, ref)

  return merge(versions.filter(v => v.hash === ref.hash).flatMap(v => rowFor(rows, v) ?? []))
}

// Below the scorecard's threshold a percentage claims more than the sample knows, so it reads as a count.
export const share = (count: number, of: number, smallSample: number) => (of < smallSample ? `${count}/${of}` : `${Math.round((count / of) * 100)}%`)

export const usd = (n: number) => `$${n.toFixed(2)}`

// How many Runs on a row ended at a Node.
export const endedAt = (row: ScorecardRow | undefined, nodeId: string) => row?.endings.find(e => e.nodeId === nodeId)?.runs ?? 0

export const EVIDENCE = "Evidence, not proof: Runs on each version worked different tickets."
