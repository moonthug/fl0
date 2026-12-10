import { z } from "zod"
import type { TriggerDef } from "../adapter.ts"
import { RoomRef, relation, type MatrixClient, type SyncEvent } from "./client.ts"

export interface SyncOptions {
  onError: (trigger: string, error: unknown) => void
  defaultIntervalSec: number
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
      let since: string | undefined
      let busy = false
      let stopped = false
      const run = async () => {
        // A slow homeserver must not stack syncs on top of each other.
        if (busy || stopped) return
        busy = true
        try {
          const c = await client()
          const room = await c.room(cfg.room)
          const bot = await c.whoami()
          const res = await c.sync(since, 0)
          // The first sync only primes, so a restarted watcher doesn't replay old messages.
          const primed = since !== undefined
          since = res.next_batch
          if (!primed) return
          const timeline = res.rooms?.join?.[room]?.timeline
          for (const event of timeline?.events ?? []) {
            if (event.type !== "m.room.message" || !wanted(event, bot, cfg)) continue
            if (stopped) return
            const message = { room, sender: event.sender, body: event.content.body, eventId: event.event_id }
            fire(Payload.parse({ ...message, ...relation(event.content) }))
          }
          // The newest messages still fired; the gap before them is reported rather than lost silently.
          if (timeline?.limited) {
            options.onError(
              "message.received",
              new Error(`more messages arrived in ${room} than one sync returns; some were skipped. Lower intervalSec to keep up`),
            )
          }
        } catch (error) {
          options.onError("message.received", error)
        } finally {
          busy = false
        }
      }
      void run()
      const timer = setInterval(run, (cfg.intervalSec ?? options.defaultIntervalSec) * 1000)
      return () => {
        stopped = true
        clearInterval(timer)
      }
    },
  }
}

export function matrixTriggers(client: () => Promise<MatrixClient>, options: SyncOptions) {
  return { "message.received": messageReceived(client, options) }
}
