import { z } from "zod"
import type { TriggerDef } from "../adapter.ts"
import { RoomRef, relation, type MatrixClient, type SyncEvent } from "./client.ts"
import type { SyncHub } from "./sync.ts"

export interface SyncOptions {
  onError: (trigger: string, error: unknown) => void
  defaultIntervalSec: number
  // The adapter's shared sync loop for a given interval.
  hub: (intervalSec: number) => SyncHub
}

// Trigger config arrives as strings from the Flow file, and "false" must not coerce to true.
const Flag = z.union([z.boolean(), z.enum(["true", "false"]).transform(v => v === "true")])

const Config = z.object({
  room: RoomRef,
  mentionsOnly: Flag.default(false),
  threadsOnly: Flag.default(false),
  prefix: z.string().min(1).optional(),
  intervalSec: z.coerce.number().positive().optional(),
})

const Payload = z.object({
  room: z.string(),
  sender: z.string(),
  body: z.string(),
  eventId: z.string(),
  threadRoot: z.string().optional(),
  replyTo: z.string().optional(),
})

function wanted(event: SyncEvent, bot: string, cfg: z.infer<typeof Config>): boolean {
  const content = event.content as {
    body?: unknown
    formatted_body?: unknown
    "m.relates_to"?: { rel_type?: unknown }
    "m.mentions"?: { user_ids?: unknown }
  }
  if (event.sender === bot || typeof content.body !== "string") return false
  if (content["m.relates_to"]?.rel_type === "m.replace") return false
  if (cfg.threadsOnly && !relation(event.content).threadRoot) return false
  if (cfg.prefix && !commanded(content.body, cfg.prefix)) return false
  if (cfg.mentionsOnly) {
    const ids = content["m.mentions"]?.user_ids
    if (!(Array.isArray(ids) && ids.includes(bot)) && !content.body.includes(bot) && !pills(content.formatted_body, bot)) return false
  }
  return true
}

// A command prefix ends at whitespace or the end of the body, so "!fl0" doesn't match "!fl0x".
function commanded(body: string, prefix: string): boolean {
  const text = body.trimStart()
  return text.startsWith(prefix) && (text.length === prefix.length || /\s/.test(text[prefix.length]!))
}

// Clients without m.mentions put the display name in body and the user id only in a matrix.to pill.
function pills(html: unknown, bot: string): boolean {
  if (typeof html !== "string") return false
  return [...html.matchAll(/https:\/\/matrix\.to\/#\/([^"'?\s>]+)/g)].some(([, id]) => {
    try {
      return decodeURIComponent(id!) === bot
    } catch {
      return false
    }
  })
}

function messageReceived(client: () => Promise<MatrixClient>, options: SyncOptions): TriggerDef<typeof Config, typeof Payload> {
  return {
    config: Config,
    payload: Payload,
    watch(raw, fire) {
      const cfg = Config.parse(raw)
      let stopped = false
      const onError = (error: unknown) => options.onError("message.received", error)
      const target = async () => {
        const c = await client()
        return { room: await c.room(cfg.room), bot: await c.whoami() }
      }
      // Checked up front too, so a wrong or encrypted room is reported without waiting for the first message.
      target().catch(onError)
      const unsubscribe = options.hub(cfg.intervalSec ?? options.defaultIntervalSec).subscribe({
        onSync: async timelines => {
          const { room, bot } = await target()
          const timeline = timelines[room]
          for (const event of timeline?.events ?? []) {
            if (event.type !== "m.room.message" || !wanted(event, bot, cfg)) continue
            if (stopped) return
            const message = { room, sender: event.sender, body: event.content.body, eventId: event.event_id }
            fire(Payload.parse({ ...message, ...relation(event.content) }))
          }
          // The newest messages still fired; the gap before them is reported rather than lost silently.
          if (timeline?.limited) {
            onError(new Error(`more messages arrived in ${room} than one sync returns; some were skipped. Lower intervalSec to keep up`))
          }
        },
        onError,
      })
      return () => {
        stopped = true
        unsubscribe()
      }
    },
  }
}

export function matrixTriggers(client: () => Promise<MatrixClient>, options: SyncOptions) {
  return { "message.received": messageReceived(client, options) }
}
