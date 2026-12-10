import { useEffect, useState } from "react"
import type { HumanChannel } from "@fl0/graph"
import { api } from "./api.ts"

// Channel type to the JSON Schema of its config, as /api/channels sends it.
export type ChannelCatalog = Record<string, Record<string, unknown>>

// Ticks or unticks a channel type; the last one stays, since a human node needs somewhere to ask.
export function toggleChannel(channels: HumanChannel[], type: string, on: boolean): HumanChannel[] {
  const has = channels.some(c => c.type === type)
  if (on) return has ? channels : [...channels, { type }]
  const rest = channels.filter(c => c.type !== type)

  return rest.length ? rest : channels
}

// The tick boxes to show: every type the server knows, then any the node names that it doesn't, so they can be unticked.
export function channelTypes(catalog: ChannelCatalog | undefined, channels: HumanChannel[]): string[] {
  const known = Object.keys(catalog ?? { ui: {} })

  return [...known, ...channels.map(c => c.type).filter(t => !known.includes(t))]
}

let channelsOnce: Promise<ChannelCatalog> | undefined

// Fetched once, as the adapter catalog is: channels only change when the server restarts.
export function useChannels(): ChannelCatalog | undefined {
  const [channels, setChannels] = useState<ChannelCatalog>()
  useEffect(() => {
    let live = true
    channelsOnce ??= api.channels().catch(() => ({ ui: {} }))
    void channelsOnce.then(c => live && setChannels(c))

    return () => { live = false }
  }, [])

  return channels
}
