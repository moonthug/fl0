import { runSubject, type FlowVersions, type RunSummary, type SqliteEventLog } from "@fl0/db"
import { endOf } from "@fl0/engine"
import type { Flow } from "@fl0/graph"
import { z } from "zod"
import { endingOf } from "../flow-stats.ts"
import type { FlowSwitch } from "../flow-switch.ts"
import type { FlowFolder } from "../flows.ts"

export type Fl0Sources = { log: SqliteEventLog; versions: FlowVersions; flows: Pick<FlowFolder, "list">; switches: FlowSwitch }

export const FINISHED = ["succeeded", "failed", "stuck", "stopped"] as const
export const STATUSES = [...FINISHED, "running", "waiting"] as const

// A Run as every op and trigger gives it: nothing in it is free text, so no name can be in it.
export const Run = z.object({
  id: z.string().describe("The Run's id."),
  flow: z.string().describe("The id of the Flow it ran."),
  version: z.number().int().describe("The Flow version it ran."),
  status: z.enum(STATUSES).describe("How it stands: succeeded, failed, stuck, stopped, running or waiting."),
  ending: z.string().optional().describe("Why it ended, such as `build failed`, `budget spent` or `stopped by a person`; left out when it gave no reason."),
  subject: z.string().optional().describe("What it was about: a ticket's key, a pull request as `#41`, or its schedule."),
  ticket: z.string().optional().describe("The key of the ticket it was about, such as `PROJ-12`; left out when it was about none."),
  pr: z.number().int().optional().describe("The number of the pull request it was about, such as `41`; left out when it was about none."),
  startedAt: z.string().describe("When it started, as an ISO time."),
  finishedAt: z.string().optional().describe("When it ended, as an ISO time."),
  costUsd: z.number().describe("What it cost, in dollars."),
  overspentUsd: z.number().optional().describe("How far it went past its budget, in dollars; left out when it didn't."),
  parentId: z.string().optional().describe("The Run that started it as a child Run."),
  failedAt: z.object({
    node: z.string().describe("The Node's id."),
    attempt: z.number().int().describe("Its last attempt, counted from 1 across retries."),
    link: z.string().describe("Where fl0's web app opens that attempt's Process, as `#/runs/<run>?node=<id>&attempt=<n>&part=process`, to put after the app's address."),
    url: z.string().optional().describe("The link after fl0's address, as FL0_URL sets it, ready for a comment; left out when FL0_URL isn't set."),
  }).optional().describe("Where a Run that didn't succeed went wrong: the Node that failed, or else the last Node it started; given only by the run triggers."),
})
export type Run = z.infer<typeof Run>

// The web app's link to a Node's attempt and part; the same format as nodeLink in apps/web/src/lib/route.ts.
export const nodeLink = (runId: string, nodeId: string, attempt: number, part: "input" | "process" | "output") =>
  `#/runs/${encodeURIComponent(runId)}?${new URLSearchParams({ node: nodeId, attempt: String(attempt), part })}`

// Where a Run went wrong: the last Node to fail since the last retry, or else the last Node started, at its last attempt.
export function failedAtOf(runId: string, events: ReturnType<SqliteEventLog["read"]>, appUrl = process.env.FL0_URL?.trim()): Run["failedAt"] {
  const sinceRetry = events.slice(events.findLastIndex(e => e.kind === "run.retried") + 1)
  const node = (sinceRetry.findLast(e => e.kind === "node.failed") ?? events.findLast(e => e.kind === "node.started")) as { nodeId?: string } | undefined
  if (!node?.nodeId) return undefined
  const attempt = events.filter(e => e.kind === "node.started" && e.nodeId === node.nodeId).length
  if (!attempt) return undefined

  const link = nodeLink(runId, node.nodeId, attempt, "process")

  return { node: node.nodeId, attempt, link, ...(appUrl && { url: `${appUrl.replace(/\/+$/, "")}/${link}` }) }
}

export function graphOf(versions: FlowVersions, run: RunSummary): Flow | undefined {
  return ((run.flowHash && versions.get(run.flowId, run.flowVersion, run.flowHash)) || undefined)?.flow
    ?? versions.forRun(run.id)
    ?? versions.get(run.flowId, run.flowVersion)?.flow
}

// A ticket's title and a branch can name someone, so only the key or number is kept.
function subjectOf(text: string): Pick<Run, "subject" | "ticket" | "pr"> {
  if (text.startsWith("cron ")) return { subject: text }

  const subject = text.split(" ")[0]!
  const pr = /^#(\d+)$/.exec(subject)?.[1]

  return pr ? { subject, pr: Number(pr) } : { subject, ticket: subject }
}

// A title its Flow gave a Run is free text, so such a Run is named from its trigger instead.
function aboutOf(log: SqliteEventLog, run: RunSummary): string | undefined {
  const started = log.started(run.id)

  return started?.title ? runSubject(started.trigger) : run.subject
}

// Shows Runs, reading each Flow version's graph once however many of its Runs there are.
export function runShower({ log, versions }: Pick<Fl0Sources, "log" | "versions">): (run: RunSummary) => Run {
  const known = new Map<string, Set<string>>()
  const idsOf = (run: RunSummary) => {
    const key = `${run.flowId}@${run.flowVersion}#${run.flowHash ?? run.id}`
    let ids = known.get(key)
    if (!ids) {
      const graph = graphOf(versions, run)
      known.set(key, ids = new Set([...(graph?.nodes ?? []), ...(graph?.edges ?? [])].map(x => x.id)))
    }

    return ids
  }

  return run => {
    const about = run.subject && aboutOf(log, run)

    return {
      id: run.id,
      flow: run.flowId,
      version: run.flowVersion,
      status: run.status,
      ...(run.reason && { ending: endingOf(run.reason, idsOf(run)) }),
      ...(about && subjectOf(about)),
      startedAt: run.startedAt,
      ...(run.finishedAt && { finishedAt: run.finishedAt }),
      costUsd: run.costUsd ?? 0,
      ...(run.overspentUsd !== undefined && { overspentUsd: run.overspentUsd }),
      ...(run.parent && { parentId: run.parent.runId }),
    }
  }
}

// Whether the Flow set this Run going: it ran it, started it as a child, retried it last, or started the Run whose ending started it, at any remove.
// So Flows that listen to each other's Runs can't go round for ever.
export function setGoingBy(log: SqliteEventLog, flowId: string, runId: string): boolean {
  const seen = new Set<string>()
  const queue = [runId]
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (seen.has(id)) continue
    seen.add(id)
    if (log.run(id)?.flowId === flowId) return true

    const events = log.read(id)
    const started = events.find(e => e.kind === "run.started")
    const trigger = started?.trigger as { run?: { id?: unknown } } | null | undefined
    if (started?.parent) queue.push(started.parent.runId)
    if (typeof trigger?.run?.id === "string") queue.push(trigger.run.id)
    // Back to the last retry a person made: what they set going again is theirs.
    for (const retried of events.filter(e => e.kind === "run.retried").reverse()) {
      if (!retried.key) break
      queue.push(askedBy(retried.key))
    }
  }

  return false
}

// The Run in an op's key, runId:nodeId:visit.
export const askedBy = (key: string) => key.split(":")[0]!

// The seq of the event that ended the Run, as its log stands.
export const endSeqOf = (log: SqliteEventLog, runId: string) => endOf(log.read(runId))?.seq
