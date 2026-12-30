import { manualInputs, RESERVED_KEYS, triggerFromInputs, type Flow } from "@fl0/graph"

type Built = { trigger: Record<string, unknown> } | { error: string }

// key=value pairs as a trigger; dotted keys nest, and each declared input is converted to its type.
export function runTrigger(flow: Pick<Flow, "nodes">, pairs: string[]): Built {
  const given = triggerFrom(pairs)

  return "error" in given ? given : triggerFromInputs(given.trigger, manualInputs(flow))
}

function triggerFrom(pairs: string[]): Built {
  const trigger: Record<string, unknown> = {}

  for (const pair of pairs) {
    const [path = "", ...rest] = pair.split("=")
    const keys = path.split(".")
    if (keys.some(k => RESERVED_KEYS.includes(k))) return { error: `input ${path}: is reserved` }

    const last = keys.pop()!
    let at = trigger
    for (const [i, key] of keys.entries()) {
      // Only own keys: toString and the like are inherited by every object.
      if (!Object.hasOwn(at, key)) at[key] = {}
      if (typeof at[key] === "string") return givenTwoWays(keys.slice(0, i + 1).join("."))
      at = at[key] as Record<string, unknown>
    }

    if (Object.hasOwn(at, last) && typeof at[last] !== "string") return givenTwoWays(path)
    at[last] = rest.join("=")
  }

  return { trigger }
}

const givenTwoWays = (path: string) => ({ error: `input ${path}: given both whole and by its fields` })
