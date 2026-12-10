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

export interface Adapter {
  id: string
  connect(): Promise<void>
  triggers: Record<string, TriggerDef>
  ops: Record<string, OpDef>
}

export const defineAdapter = (adapter: Adapter) => adapter
