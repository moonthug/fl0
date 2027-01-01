import { useSyncExternalStore } from "react"
import { api } from "./api.ts"
import type { HumanOptions } from "@fl0/graph"
import type { Ask } from "./questions.ts"
import type { Cause } from "./retryForm.ts"

// What GET /api/needs-you lists; mirrors the server's, which the web does not import.
export type NeedsYouItem = {
  runId: string
  flowId: string
  subject?: string
  flowName?: string
  kind: "failed" | "waiting"
  at: string
  cause?: Cause
  causeText?: string
  stoppedAt?: string
  question?: string
  nodeId?: string
  until?: string
  options?: HumanOptions
  asks?: Ask[]
  pr?: string
  // The ending the row shows, sent with a dismissal so a Run that ended again since isn't hidden unseen.
  finishedAt?: string
}

export type Action = { kind: "retry"; label: string; preset: Cause } | { kind: "open-pr"; label: string } | { kind: "dismiss"; label: string }

const retry = (label: string, preset: Cause): Action => ({ kind: "retry", label, preset })
const OPEN_PR: Action = { kind: "open-pr", label: "Open PR" }
const DISMISS: Action = { kind: "dismiss", label: "Dismiss" }

// The one place the main action fits the cause, for Needs you and the What went wrong panel; Open PR only when there is a PR, and every failed Run can be dismissed.
export function actionsFor(cause: Cause, hasPr: boolean): { main: Action; also: Action[] } {
  const pr = hasPr ? [OPEN_PR] : []
  switch (cause) {
    case "out-of-tries": return { main: retry("Try again", cause), also: [...pr, DISMISS] }
    case "budget": return { main: retry("Add to the budget", cause), also: [DISMISS] }
    case "merge-conflict": return hasPr ? { main: OPEN_PR, also: [retry("Retry", cause), DISMISS] } : { main: retry("Retry", cause), also: [DISMISS] }
    default: return { main: retry("Retry", "other"), also: [DISMISS] }
  }
}

const POLL_MS = 3000

// Polled like the Runs list, so a Run that fails shows, and the count on the Runs tab goes up, without a reload.
class NeedsYouFeed {
  private items: NeedsYouItem[] = []
  private listeners = new Set<() => void>()
  private timer: ReturnType<typeof setInterval> | undefined
  // Dismissed, until the next read of the list no longer has them.
  private hidden = new Set<string>()

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    if (!this.timer) {
      void this.read()
      this.timer = setInterval(() => void this.read(), POLL_MS)
    }

    return () => {
      this.listeners.delete(listener)
      if (!this.listeners.size && this.timer) (clearInterval(this.timer), (this.timer = undefined))
    }
  }

  snapshot = () => this.items

  // A server that can't be read leaves the list as it was, to try again on the next poll.
  read = async () => {
    try {
      const items = await api.needsYou()
      if (Array.isArray(items)) this.set(items)
    } catch {
      // Nothing to do until the next poll.
    }
  }

  // The row stays until the server has taken the dismissal, so a failure can be shown beside its Dismiss button; finishedAt is the ending the person saw.
  dismiss = async (runId: string, finishedAt?: string) => {
    await api.dismiss(runId, { ...(finishedAt && { finishedAt }) })
    this.hidden.add(runId)
    this.set(this.all)
    await this.read()
    this.hidden.delete(runId)
  }

  private all: NeedsYouItem[] = []

  private set(items: NeedsYouItem[]) {
    this.all = items
    this.items = items.filter(i => !this.hidden.has(i.runId))
    this.listeners.forEach(l => l())
  }
}

export const needsYouFeed = new NeedsYouFeed()

export function useNeedsYou(): { items: NeedsYouItem[]; dismiss(runId: string, finishedAt?: string): Promise<void>; refresh(): Promise<void> } {
  const items = useSyncExternalStore(needsYouFeed.subscribe, needsYouFeed.snapshot)

  return { items, dismiss: needsYouFeed.dismiss, refresh: needsYouFeed.read }
}

type Ev = { kind: string; nodeId?: string; output?: unknown }

// The Nodes the Run went through, in the order it first reached them, each with how many times it started.
export function pathOf(events: readonly Ev[]): { nodeId: string; rounds: number }[] {
  const rounds = new Map<string, number>()
  for (const e of events) if (e.kind === "node.started" && e.nodeId) rounds.set(e.nodeId, (rounds.get(e.nodeId) ?? 0) + 1)

  return [...rounds].map(([nodeId, n]) => ({ nodeId, rounds: n }))
}

// What the last Node to report findings left open, such as a review's; none when no Node did.
export function findingsOf(events: readonly Ev[]): string[] {
  const last = events.findLast(e => e.kind === "node.finished" && (e.output as { findings?: unknown } | null)?.findings !== undefined)
  const findings = (last?.output as { findings?: unknown } | undefined)?.findings
  const list = Array.isArray(findings) ? findings : findings ? [findings] : []

  return list.map(f => (typeof f === "string" ? f : JSON.stringify(f)))
}
