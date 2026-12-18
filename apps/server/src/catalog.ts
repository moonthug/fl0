import type { Adapter } from "@fl0/adapters"
import type { OutputCatalog } from "@fl0/graph"
import { z } from "zod"

// Output side for what a template reads, as it sees what op.output parsed; input side for what a node is given. Anything JSON Schema can't say reads as any value.
const toJson = (schema: z.ZodType, io: "input" | "output") => z.toJSONSchema(schema, { io, unrepresentable: "any", override: io === "input" ? keepExamples : undefined }) as Record<string, unknown>

// Zod drops examples from a transforming key's input side, but ours are the text a node gives, such as "bug,ui", so the canvas keeps them as placeholders.
const keepExamples = ({ zodSchema, jsonSchema }: { zodSchema: unknown; jsonSchema: Record<string, unknown> }) => {
  const examples = z.globalRegistry.get(zodSchema as z.ZodType)?.examples
  if (examples !== undefined && jsonSchema.examples === undefined) jsonSchema.examples = examples
}

// What each adapter's ops take and return and its triggers take and fire with, for the canvas's forms and {{…}} suggestions.
export function outputCatalog(adapters: Record<string, Pick<Adapter, "ops" | "triggers" | "icon">>): OutputCatalog {
  const map = <T>(record: Record<string, T>, f: (value: T) => z.ZodType, io: "input" | "output") =>
    Object.fromEntries(Object.entries(record).map(([k, v]) => [k, toJson(f(v), io)]))

  return Object.fromEntries(Object.entries(adapters).map(([id, a]) => [id, {
    ops: map(a.ops, op => op.output, "output"),
    triggers: map(a.triggers, t => t.payload, "output"),
    opInputs: map(a.ops, op => op.input, "input"),
    triggerConfigs: map(a.triggers, t => t.config, "input"),
    ...(a.icon && { icon: a.icon }),
  }]))
}

// The channel types a human node can ask on, with the JSON Schema of each one's config, for the canvas's tick boxes.
export function channelCatalog(channels: Record<string, { config: z.ZodType }>): Record<string, Record<string, unknown>> {
  return Object.fromEntries(Object.entries(channels).map(([type, c]) => [type, toJson(c.config, "input")]))
}
