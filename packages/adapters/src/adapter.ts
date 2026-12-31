import type { HumanAnswer, HumanOptions } from "@fl0/graph"
import type { z } from "zod"
import type { AdapterSettings, CheckResult } from "./settings.ts"

// What a Run's end resolves to when it was accepted but never started, as when the watcher stops with it still queued.
export const NOT_STARTED = Symbol("fl0.notStarted")

// What a trigger has already fired for, kept by the watcher so a restart fires only for what arrived meanwhile.
export interface TriggerMemory {
  // Whether the trigger has taken its baseline, in this process or an earlier one.
  primed(): boolean
  has(key: string): boolean
  // Remembers the keys, and that the baseline is taken.
  add(keys: string[]): void
  forget(keys: string[]): void
  keys(): string[]
  // Told why a queue left a ticket out, so the Logs page can say; the watcher keeps each ticket and reason once.
  skipped?(ticket: string, reason: SkipReason): void
}

// Why a queue left a ticket out: key is stable, such as label:parked, and text is what a person reads.
export type SkipReason = { key: string; text: string }

// A memory that lasts as long as the process: what a trigger gets when the watcher keeps none.
export function processMemory(): TriggerMemory {
  const seen = new Set<string>()
  let primed = false

  return {
    primed: () => primed,
    has: key => seen.has(key),
    add: keys => {
      primed = true
      for (const key of keys) seen.add(key)
    },
    forget: keys => keys.forEach(key => seen.delete(key)),
    keys: () => [...seen],
  }
}

// The Flow whose trigger is watching, so a trigger on fl0's own Runs can leave out the ones that Flow set going.
export type Listener = { flowId: string }

export interface TriggerDef<C extends z.ZodType = z.ZodType, P extends z.ZodType = z.ZodType> {
  config: C
  payload: P
  // `fire` gives the Run's end, or undefined when no Run started (its ticket is busy, or the watcher is stopping).
  // `memory` is this trigger's own; a trigger that keeps nothing between looks ignores it.
  watch(config: z.infer<C>, fire: (payload: z.infer<P>) => Promise<unknown> | undefined, memory?: TriggerMemory, listener?: Listener): () => void
  // Its memory lasts while the watcher runs and carries over to the trigger that replaces it when its config changes.
  carryMemory?: true
  // A queue's tickets as the watcher would take them, and what holds the rest, so the trigger's panel can show them.
  queue?(config: unknown): Promise<TriggerQueue>
}

// A ticket in a queue; url opens it on its board, when the adapter knows how.
// stacksOn: the blocker in review whose open PR a ready ticket is built on instead of waiting for it to be Done (ADR 0029).
export type QueuedTicket = { key: string; title: string; url?: string; stacksOn?: { key: string; url?: string; pr: number; prUrl?: string } }
// Why a queue holds a ticket back: the open tickets blocking it, none when they couldn't be read, or a hold label.
export type QueueHold = { kind: "blocked"; by: { key: string; url?: string }[] } | { kind: "label"; label: string }
export type TriggerQueue = { ready: QueuedTicket[]; skipped: (QueuedTicket & { hold: QueueHold })[] }

// What running an op again does, so validate can tell whether a store node's retry is safe.
export type OpEffect =
  // Changes nothing.
  | "read"
  // Running it twice leaves things as once does, such as setting labels or reusing an open PR.
  | "idempotent"
  // Changes something, and finds what an earlier call with the same key did rather than doing it again.
  | "keyed"
  // Changes something, and a second call may do it twice.
  | "write"

// An op's refusal: thrown when a retry can't change the answer, so the store node fails once instead of retrying.
export class OpRefused extends Error {
  override readonly cause = "adapter:refused"
}

// `key` is the same on each attempt of one node visit (runId:nodeId:visit); `signal` aborts when the node is.
export type OpRun = { key: string; signal: AbortSignal }

export interface OpDef<I extends z.ZodType = z.ZodType, O extends z.ZodType = z.ZodType> {
  input: I
  output: O
  effect?: OpEffect
  run(input: z.infer<I>, opts: OpRun): Promise<z.infer<O>>
}

// JSON saying where a channel posted a question, so it can listen for the answer and close the question there.
export type AskRef = unknown

export interface ChannelDef<C extends z.ZodType = z.ZodType> {
  config: C
  // Posts the question, with how it may be answered (already rendered); the ref it returns is kept on the run, so it survives a restart.
  ask(q: { runId: string; nodeId: string; question: string; options?: HumanOptions; config: z.infer<C> }): Promise<AskRef>
  // Calls `answered` for each answer to one of `asks`; returns how to stop listening.
  listen(asks: AskRef[], answered: (ref: AskRef, answer: HumanAnswer, by: string) => void): () => void
  // Marks the question as settled, with a note on how.
  close(ref: AskRef, note: string): Promise<void>
}

// An SVG's inner markup and viewBox, drawn in currentColor so it takes the theme's colour on the canvas.
export type AdapterIcon = { viewBox: string; body: string }

export interface Adapter {
  id: string
  // Without one the canvas draws a generic plug.
  icon?: AdapterIcon
  // What it reads under `adapters.<id>` in fl0.yaml, and how to set it up; without one it needs nothing.
  settings?: AdapterSettings
  connect(): Promise<void>
  // Connects with its settings and says, in plain words and without a secret, who it acts as or what to fix.
  check?(): Promise<CheckResult>
  triggers: Record<string, TriggerDef>
  ops: Record<string, OpDef>
  // Places a human node can ask, by type name.
  channels?: Record<string, ChannelDef>
}

export const defineAdapter = (adapter: Adapter) => adapter
