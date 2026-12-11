import type { HumanAnswer, HumanOptions } from "@fl0/graph"
import type { z } from "zod"

export interface TriggerDef<C extends z.ZodType = z.ZodType, P extends z.ZodType = z.ZodType> {
  config: C
  payload: P
  // `fire` gives the Run's end, or undefined when no Run started (its ticket is busy, or the watcher is stopping).
  watch(config: z.infer<C>, fire: (payload: z.infer<P>) => Promise<unknown> | undefined): () => void
}

export interface OpDef<I extends z.ZodType = z.ZodType, O extends z.ZodType = z.ZodType> {
  input: I
  output: O
  run(input: z.infer<I>): Promise<z.infer<O>>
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
  connect(): Promise<void>
  triggers: Record<string, TriggerDef>
  ops: Record<string, OpDef>
  // Places a human node can ask, by type name.
  channels?: Record<string, ChannelDef>
}

export const defineAdapter = (adapter: Adapter) => adapter
