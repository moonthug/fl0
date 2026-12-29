import { manualInputs, triggerFromInputs, type Flow } from "@fl0/graph"

// key=value pairs as a trigger; dotted keys nest, and each declared input is converted to its type.
export function runTrigger(flow: Pick<Flow, "nodes">, pairs: string[]): { trigger: Record<string, unknown> } | { error: string } {
  return triggerFromInputs(triggerFrom(pairs), manualInputs(flow))
}

function triggerFrom(pairs: string[]) {
  const trigger: Record<string, unknown> = {}

  for (const pair of pairs) {
    const [path, ...rest] = pair.split("=")
    const keys = path!.split(".")
    let at = trigger
    for (const key of keys.slice(0, -1)) at = (at[key] ??= {}) as Record<string, unknown>
    at[keys.at(-1)!] = rest.join("=")
  }

  return trigger
}
