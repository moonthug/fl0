import type { ScorecardRow } from "./api.ts"
import type { VersionRef } from "./versions.ts"

// How many of a Flow's newest finished Runs the canvas scores, as the design's "last 60 finished Runs".
export const LAST = 60

// A version's row: the one on its graph, else the one for its Runs from before Runs named their graph; a row the server folded (≡) stands for each of its versions.
export function rowFor(rows: ScorecardRow[], ref: VersionRef): ScorecardRow | undefined {
  const ofVersion = rows.filter(r => (r.versions ?? [r.flowVersion]).includes(ref.version))

  return ofVersion.find(r => r.flowHash !== undefined && r.flowHash === ref.hash) ?? ofVersion.find(r => r.flowHash === undefined)
}

// Below the scorecard's threshold a percentage claims more than the sample knows, so it reads as a count.
export const share = (count: number, of: number, smallSample: number) => (of < smallSample ? `${count}/${of}` : `${Math.round((count / of) * 100)}%`)

export const usd = (n: number) => `$${n.toFixed(2)}`

// How many Runs on a row ended at a Node.
export const endedAt = (row: ScorecardRow | undefined, nodeId: string) => row?.endings.find(e => e.nodeId === nodeId)?.runs ?? 0

// 🔁 when most Runs that ended at a Node were stuck there, as in a loop; ⏹ when they were stopped; ⛔ when it failed them.
export function endingGlyph(ending: ScorecardRow["endings"][number]): string {
  const { failed = 0, stuck = 0, stopped = 0 } = ending.statuses

  return stuck > failed && stuck >= stopped ? "🔁" : stopped > failed && stopped > stuck ? "⏹" : "⛔"
}

export const EVIDENCE = "Evidence, not proof: Runs on each version worked different tickets."
