import type { FlowSource, FlowVersionSummary, RunSummary } from "@fl0/db"

// One version of a Flow as `fl0 flows history` lists it; `hashes` are its graphs in the order they were seen.
export type HistoryRow = {
  version: number
  hash: string | null
  hashes: string[]
  // The other Flow this one was copied from, when it was.
  parentId: string | null
  parentVersion: number | null
  source: FlowSource | null
  savedAt: string
  by: string | null
  commit: string | null
  note: string | null
  runs: number
  succeeded: number
  // The latest earlier version whose graph this version's first graph equals.
  sameAs: number | null
}

// Runs whose version has no row in the history, so nothing can be compared with them.
export type History = { rows: HistoryRow[]; unstored: { runs: number; versions: number[] } }

export type HistoryOptions = { all?: boolean; now: Date }

const SHOWN = 10
const short = (hash: string | null) => (hash ? hash.slice(0, 6) : "—")

// Folds the versions, newest first as FlowVersions.list gives them, with the Runs of the same Flow.
export function historyOf(versions: FlowVersionSummary[], runs: RunSummary[]): History {
  const rows: HistoryRow[] = []
  for (const v of versions) {
    const row = rows.find(r => r.version === v.version)
    if (row) {
      if (v.hash && !row.hashes.includes(v.hash)) row.hashes.push(v.hash)
      continue
    }
    const { version, hash, parentId, parentVersion, source, savedAt, by, commit, note } = v
    rows.push({ version, hash, hashes: hash ? [hash] : [], parentId: parentId ?? null, parentVersion, source, savedAt, by, commit, note, runs: 0, succeeded: 0, sameAs: null })
  }
  for (const row of rows) row.sameAs = rows.find(r => r.version < row.version && row.hash !== null && r.hashes.includes(row.hash))?.version ?? null

  const unstored = { runs: 0, versions: [] as number[] }
  for (const run of runs) {
    // A Run that names its graph counts for the version holding it, even when its version number says otherwise.
    const byHash = run.flowHash ? (rows.find(r => r.version === run.flowVersion && r.hashes.includes(run.flowHash!)) ?? rows.find(r => r.hashes.includes(run.flowHash!))) : undefined
    const row = byHash ?? rows.find(r => r.version === run.flowVersion)
    if (!row) {
      unstored.runs++
      if (!unstored.versions.includes(run.flowVersion)) unstored.versions.push(run.flowVersion)
      continue
    }
    row.runs++
    if (run.status === "succeeded") row.succeeded++
  }

  return { rows, unstored }
}

export function formatHistory(id: string, { rows, unstored }: History, { all, now }: HistoryOptions): string[] {
  const shown = all ? rows : rows.slice(0, SHOWN)
  const table = [
    ["ver", "hash", "from", "source", "when", "by", "runs", "✓", "note"],
    ...shown.map(r => [
      `v${r.version}`,
      short(r.hash),
      r.parentVersion === null ? "—" : `${r.parentId ? `${r.parentId} ` : ""}v${r.parentVersion}`,
      r.source ?? "—",
      ago(r.savedAt, now),
      who(r),
      String(r.runs),
      share(r),
      noteOf(r),
    ]),
  ]
  const widths = table[0]!.map((_, i) => Math.max(...table.map(cells => cells[i]!.length)))
  const RIGHT = 6
  const lines = table.map(cells => cells.map((c, i) => (i === cells.length - 1 ? c : i === RIGHT ? c.padStart(widths[i]!) : c.padEnd(widths[i]!))).join("  ").trimEnd())

  if (rows.length > shown.length) lines.push(`… ${rows.length - shown.length} more (--all)`)
  if (unstored.runs > 0) lines.push(`⚠ ${unstored.runs} Run${unstored.runs === 1 ? "" : "s"} on ${versionRanges(unstored.versions)} have no stored graph: fl0 flows history ${id} --from-git`)

  return lines
}

// Versions as ranges of consecutive ones, such as v1–v3, v5.
export function versionRanges(versions: number[]): string {
  const sorted = [...new Set(versions)].sort((a, b) => a - b)
  const ranges: [number, number][] = []
  for (const v of sorted) {
    const last = ranges.at(-1)
    if (last && v === last[1] + 1) last[1] = v
    else ranges.push([v, v])
  }

  return ranges.map(([a, b]) => (a === b ? `v${a}` : `v${a}–v${b}`)).join(", ")
}

function ago(at: string, now: Date): string {
  const minutes = Math.floor((now.getTime() - new Date(at).getTime()) / 60_000)
  if (minutes < 1) return "just now"
  if (minutes < 60) return `${minutes}m ago`
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h ago`

  return `${Math.floor(minutes / (60 * 24))}d ago`
}

// Git holds a commit's author, so a version from git shows its commit, and the pull request a squash merge names.
function who(row: HistoryRow): string {
  if (row.commit) {
    const pr = row.note?.match(/\(#(\d+)\)\s*$/)

    return `${row.commit.slice(0, 7)}${pr ? ` (#${pr[1]})` : ""}`
  }

  return row.by ?? "—"
}

// Below 5 Runs a share says little, so the count is shown instead.
function share({ runs, succeeded }: HistoryRow): string {
  if (runs === 0) return "—"
  if (runs < 5) return `${succeeded}/${runs}`

  return `${Math.round((succeeded / runs) * 100)}%`
}

function noteOf(row: HistoryRow): string {
  const marks = [
    ...(row.sameAs !== null ? [`≡ v${row.sameAs}`] : []),
    ...(row.hashes.length > 1 ? [`⚠ ${row.hashes.length} graphs: ${row.hashes.map(short).join(", ")}`] : []),
  ]

  // The pull request a git row names already shows under by.
  const note = row.commit ? row.note?.replace(/\s*\(#\d+\)\s*$/, "") : row.note

  return [...marks, note ?? ""].join(" ").trim()
}
