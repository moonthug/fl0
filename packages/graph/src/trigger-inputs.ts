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
