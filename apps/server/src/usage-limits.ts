import { DEFAULT_PROVIDER, type Flow, type ProviderId } from "@fl0/graph"

// A provider whose usage has run out, and when it resets (epoch ms).
export type LimitInForce = { provider: ProviderId; until: number }

// How a reset is shown to people, in local time; the day only when it isn't today.
export function resetText(until: number | string, now = Date.now()): string {
  const at = new Date(until)
  const today = at.toDateString() === new Date(now).toDateString()

  return at.toLocaleString(undefined, { hour: "2-digit", minute: "2-digit", ...(!today && { weekday: "short", day: "numeric", month: "short" }) })
}

// The providers whose agents a Run of the Flow may start, those of the Flows its subflow Nodes run too; a judge decision runs on Claude.
export function providersOf(flow: Flow, read: (id: string) => Flow | undefined, seen = new Set<string>()): Set<ProviderId> {
  const found = new Set<ProviderId>()
  if (seen.has(flow.id)) return found
  seen.add(flow.id)
  for (const node of flow.nodes) {
    if (node.type === "agent") found.add(node.provider ?? DEFAULT_PROVIDER)
    if (node.type === "decision" && node.mode === "judge") found.add("claude")
    const child = node.type === "subflow" ? read(node.flow) : undefined
    if (child) for (const provider of providersOf(child, read, seen)) found.add(provider)
  }

  return found
}

// The limit that would stop a Run of the Flow now, the one that lasts longest when it uses several providers.
export function limitOn(flow: Flow, limits: ReadonlyMap<string, number>, read: (id: string) => Flow | undefined): LimitInForce | undefined {
  if (!limits.size) return undefined

  return [...providersOf(flow, read)]
    .flatMap(provider => { const until = limits.get(provider); return until === undefined ? [] : [{ provider, until }] })
    .sort((a, b) => b.until - a.until)[0]
}
