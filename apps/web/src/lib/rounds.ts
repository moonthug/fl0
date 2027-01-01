import type { AttemptLine, NodeLine } from "./logs.ts"

// A row is a Node the Run reached, or one it didn't that the page was asked to show.
export type RowState = NodeLine["state"] | "unreached"
export type RowLine = Omit<NodeLine, "state"> & { state: RowState }
export type RowAttempt = Omit<AttemptLine, "startedAt" | "state"> & { startedAt?: string; state: RowState }

// A Node with the attempts one row stands for: all of them, or those of one pass.
export type NodeAttempts = { node: RowLine; attempts: RowAttempt[] }
export type Pass = { pass: number; rows: NodeAttempts[] }
export type Section = ({ kind: "node" } & NodeAttempts) | { kind: "loop"; loop: number; nodes: NodeAttempts[]; passes: Pass[] }

// A line without attempts, as of a Node still queued or never reached, stands for its one attempt.
export const attemptsOfLine = (node: RowLine): RowAttempt[] =>
  node.attemptLines?.length
    ? node.attemptLines
    : [{ attempt: 1, costUsd: node.costUsd, state: node.state, ...(node.startedAt && { startedAt: node.startedAt }), ...(node.durationMs !== undefined && { durationMs: node.durationMs }), ...(node.port && { port: node.port }), ...(node.reason && { reason: node.reason }) }]

const startOf = (attempts: RowAttempt[]) => attempts[0]?.startedAt ?? "~"
const byStart = (a: { attempts: RowAttempt[] }, b: { attempts: RowAttempt[] }) => (startOf(a.attempts) < startOf(b.attempts) ? -1 : startOf(a.attempts) > startOf(b.attempts) ? 1 : 0)

// The Run top to bottom as it went: each Node once, and each loop it went round again as one box of passes, where the box first began.
export function sectionsOf(lines: RowLine[]): Section[] {
  const all = lines.map(node => ({ node, attempts: attemptsOfLine(node) })).sort(byStart)
  const loops = new Map<number, NodeAttempts[]>()
  for (const n of all) if (n.node.loop !== undefined) loops.set(n.node.loop, [...(loops.get(n.node.loop) ?? []), n])

  const drawn = new Set<number>()

  return all.flatMap((n): Section[] => {
    const { loop } = n.node
    if (loop === undefined) return [{ kind: "node", ...n }]
    if (drawn.has(loop)) return []
    drawn.add(loop)
    const nodes = loops.get(loop)!

    return [{ kind: "loop", loop, nodes, passes: passesOf(nodes) }]
  })
}

function passesOf(nodes: NodeAttempts[]): Pass[] {
  const numbers = [...new Set(nodes.flatMap(n => n.attempts.map(a => a.pass ?? 1)))].sort((a, b) => a - b)

  return numbers.map(pass => ({
    pass,
    rows: nodes.map(n => ({ node: n.node, attempts: n.attempts.filter(a => (a.pass ?? 1) === pass) })).filter(n => n.attempts.length).sort(byStart),
  }))
}

export const isGoing = (a: RowAttempt) => a.state === "running" || a.state === "waiting"

// How long an attempt took, or has taken so far.
export const tookMs = (a: RowAttempt, now: number): number | undefined => a.durationMs ?? (isGoing(a) && a.startedAt ? Math.max(0, now - Date.parse(a.startedAt)) : undefined)

// What the attempts took and cost together; side by side ones count in full, and waits between them don't.
export const totalOf = (attempts: RowAttempt[], now: number) => ({
  tookMs: attempts.reduce((sum, a) => sum + (tookMs(a, now) ?? 0), 0),
  costUsd: attempts.reduce((sum, a) => sum + a.costUsd, 0),
})

// How a pass stands: what is still going first, then what failed for good.
export function stateOf(rows: NodeAttempts[]): RowState {
  const states = rows.map(r => r.attempts.at(-1)!.state)

  return (["running", "waiting", "failed"] as const).find(s => states.includes(s)) ?? "finished"
}

// The attempt that started last, which in a pass that isn't the last is the one that sent the Run back.
export const lastStarted = (rows: NodeAttempts[]): RowAttempt => rows.flatMap(r => r.attempts).reduce((a, b) => ((b.startedAt ?? "") >= (a.startedAt ?? "") ? b : a))

export type Counts = { passes: number; retries: number; by?: string }

// How often the attempts went round, were retried by the engine, and by whom when a person retried the Run.
export function countsOf(attempts: RowAttempt[]): Counts {
  const first = new Set<number>()
  let retries = 0
  for (const a of attempts) {
    const pass = a.pass ?? 1
    if (first.has(pass) && !a.by) retries++
    first.add(pass)
  }
  const by = attempts.findLast(a => a.by)?.by

  return { passes: first.size, retries, ...(by && { by }) }
}
