import type { Flow, TriggerInput } from "./schema.ts"

// Text as an input's declared type, so fl0 run and Start Run give a Run the same values.
export function parseTriggerInput(raw: string, type: TriggerInput["type"] | undefined): { value: unknown } | { error: string } {
  switch (type) {
    case "number": {
      const n = Number(raw)
      return raw.trim() !== "" && Number.isFinite(n) ? { value: n } : { error: "takes a number" }
    }
    case "boolean":
      return raw === "true" || raw === "false" ? { value: raw === "true" } : { error: "takes true or false" }
    case "object": {
      let v: unknown
      try { v = JSON.parse(raw) } catch { v = undefined }
      return v && typeof v === "object" && !Array.isArray(v) ? { value: v } : { error: "takes a JSON object" }
    }
    default:
      return { value: raw }
  }
}

// The inputs the Flow's manual trigger declares, or none.
export function manualInputs(flow: Pick<Flow, "nodes">): TriggerInput[] {
  for (const n of flow.nodes) if (n.type === "trigger" && n.source === "manual" && n.inputs) return n.inputs

  return []
}

// A trigger given as text with each declared input converted and defaulted; keys not declared pass through as they are.
export function triggerFromInputs(given: Record<string, unknown>, inputs: readonly TriggerInput[]): { trigger: Record<string, unknown> } | { error: string } {
  const trigger = { ...given }
  for (const input of inputs) {
    const raw = Object.hasOwn(given, input.key) ? given[input.key] : input.default
    if (raw === undefined || raw === "") {
      if (input.required) return { error: `input ${input.key}: required` }
      delete trigger[input.key]
      continue
    }
    if (typeof raw !== "string") {
      // Dotted keys build an object, which only an object input takes.
      if (input.type === "object") continue
      const typed = parseTriggerInput("", input.type)
      return { error: `input ${input.key}: ${"error" in typed ? typed.error : "takes text"}` }
    }
    const typed = parseTriggerInput(raw, input.type)
    if ("error" in typed) return { error: `input ${input.key}: ${typed.error}` }
    trigger[input.key] = typed.value
  }

  return { trigger }
}

// A Flow a subflow Node runs, with declared inputs and outputs (ADR 0031).
export function isSubflow(flow: Pick<Flow, "kind">): boolean {
  return flow.kind === "subflow"
}

// The resolved input a subflow Node gives a Subflow, checked and converted against its declared inputs.
export function checkSubflowInput(given: unknown, inputs: readonly TriggerInput[]): { trigger: Record<string, unknown> } | { error: string } {
  if (!given || typeof given !== "object" || Array.isArray(given)) return { error: "input: takes an object of the declared inputs" }
  const trigger: Record<string, unknown> = { ...given }
  for (const key of Object.keys(trigger)) if (!inputs.some(i => i.key === key)) return { error: `input ${key}: not declared` }
  for (const input of inputs) {
    const value = trigger[input.key]
    if (value === undefined || value === null || value === "") {
      if (input.required) return { error: `input ${input.key}: required` }
      delete trigger[input.key]
      continue
    }
    const typed = typedValue(value, input.type ?? "string")
    if ("error" in typed) return { error: `input ${input.key}: ${typed.error}` }
    trigger[input.key] = typed.value
  }

  return { trigger }
}

// A value as the declared type: text converts to a number, boolean or object the way Start Run does.
export function typedValue(value: unknown, type: "string" | "number" | "boolean" | "object"): { value: unknown } | { error: string } {
  if (typeof value === "string") return type === "string" ? { value } : parseTriggerInput(value, type)
  if (type === "object") return value && typeof value === "object" && !Array.isArray(value) ? { value } : { error: "takes an object" }
  if (type === "string") return typeof value === "number" || typeof value === "boolean" ? { value: String(value) } : { error: "takes text" }
  if (typeof value === type) return { value }

  return { error: type === "number" ? "takes a number" : "takes true or false" }
}
