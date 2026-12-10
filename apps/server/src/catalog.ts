import type { Adapter } from "@fl0/adapters"
import type { OutputCatalog } from "@fl0/graph"
import { z } from "zod"

// Output side, since a store node's template sees what op.output parsed; anything JSON Schema can't say reads as any value.
const toJson = (schema: z.ZodType) => z.toJSONSchema(schema, { io: "output", unrepresentable: "any" }) as Record<string, unknown>

// What each adapter's ops return and triggers fire with, for the canvas to suggest {{…}} fields from.
export function outputCatalog(adapters: Record<string, Pick<Adapter, "ops" | "triggers" | "icon">>): OutputCatalog {
  const map = <T>(record: Record<string, T>, f: (value: T) => z.ZodType) => Object.fromEntries(Object.entries(record).map(([k, v]) => [k, toJson(f(v))]))

  return Object.fromEntries(Object.entries(adapters).map(([id, a]) => [id, { ops: map(a.ops, op => op.output), triggers: map(a.triggers, t => t.payload), ...(a.icon && { icon: a.icon }) }]))
}

// The channel types a human node can ask on, with the JSON Schema of each one's config, for the canvas's tick boxes.
export function channelCatalog(channels: Record<string, { config: z.ZodType }>): Record<string, Record<string, unknown>> {
  return Object.fromEntries(Object.entries(channels).map(([type, c]) => [type, z.toJSONSchema(c.config, { io: "input", unrepresentable: "any" }) as Record<string, unknown>]))
}
