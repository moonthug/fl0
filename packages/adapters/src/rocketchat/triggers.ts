import { z } from "zod"
import type { TriggerDef } from "../adapter.ts"
import { RoomRef, type Message, type RocketChatClient } from "./client.ts"
import type { StreamHub } from "./stream.ts"

export interface StreamOptions {
  onError: (trigger: string, error: unknown) => void
  hub: StreamHub
}

// Trigger config arrives as strings from the Flow file, and "false" must not coerce to true.
const Flag = z.union([z.boolean(), z.enum(["true", "false"]).transform(v => v === "true")])

const Config = z.object({
  room: RoomRef,
  mentionsOnly: Flag.default(false),
  threadsOnly: Flag.default(false),
  prefix: z.string().min(1).optional(),
})

const Payload = z.object({
  room: z.string(),
  sender: z.string(),
  body: z.string(),
  msgId: z.string(),
  threadRoot: z.string().optional(),
})

function wanted(message: Message, bot: { _id: string; username: string }, cfg: z.infer<typeof Config>): message is Message & { msg: string } {
  if (message.u._id === bot._id || message.t || message.editedAt || typeof message.msg !== "string" || !message.msg) return false
  if (cfg.threadsOnly && !message.tmid) return false
  if (cfg.prefix && !commanded(message.msg, cfg.prefix)) return false
  // The server lists mentions, but a typed @username counts too; "@fl0." ends a sentence, "@fl0.bot" is someone else.
  if (cfg.mentionsOnly) {
    const typed = new RegExp(`(^|\\s)@${escape(bot.username)}(?![\\w.-]*[\\w-])`).test(message.msg)
    if (!message.mentions?.some(m => m._id === bot._id) && !typed) return false
  }
  return true
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

// A command prefix ends at whitespace or the end of the body, so "!fl0" doesn't match "!fl0x".
function commanded(body: string, prefix: string): boolean {
  const text = body.trimStart()
  return text.startsWith(prefix) && (text.length === prefix.length || /\s/.test(text[prefix.length]!))
}

function messageReceived(client: () => Promise<RocketChatClient>, options: StreamOptions): TriggerDef<typeof Config, typeof Payload> {
  return {
    config: Config,
    payload: Payload,
    watch(raw, fire) {
      const cfg = Config.parse(raw)
      let stopped = false
      const onError = (error: unknown) => options.onError("message.received", error)
      const target = async () => {
        const c = await client()
        return { room: await c.room(cfg.room), bot: await c.me() }
      }
      let resolved: ReturnType<typeof target> | undefined
      const ready = () => {
        resolved ??= target()
        resolved.catch(() => (resolved = undefined))
        return resolved
      }
      // Checked up front too, so a wrong room is reported without waiting for the first message.
      ready().catch(onError)
      const unsubscribe = options.hub.subscribe({
        onMessage: async message => {
          const { room, bot } = await ready()
          if (stopped || message.rid !== room || !wanted(message, bot, cfg)) return
          const sender = message.u.username ?? message.u._id
          fire(Payload.parse({ room, sender, body: message.msg, msgId: message._id, ...(message.tmid && { threadRoot: message.tmid }) }))
        },
        onError,
        // The stream pushes each new message, so there is nothing to catch up on.
        onReconnect: () => {},
      })
      return () => {
        stopped = true
        unsubscribe()
      }
    },
  }
}

export function rocketChatTriggers(client: () => Promise<RocketChatClient>, options: StreamOptions) {
  return { "message.received": messageReceived(client, options) }
}
