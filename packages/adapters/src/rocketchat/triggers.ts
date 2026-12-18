import { fieldHelp } from "@fl0/graph"
import { z } from "zod"
import type { TriggerDef } from "../adapter.ts"
import { RoomRef, type Message, type RocketChatClient } from "./client.ts"
import { justEdited, time, type StreamHub } from "./stream.ts"

export interface StreamOptions {
  onError: (trigger: string, error: unknown) => void
  hub: StreamHub
}

// Trigger config arrives as strings from the Flow file, and "false" must not coerce to true.
const Flag = z.union([z.boolean(), z.enum(["true", "false"]).transform(v => v === "true")])

const Config = z.object({
  room: RoomRef.describe("The room to listen in, as #name or its id."),
  mentionsOnly: Flag.default(false).meta(fieldHelp(["`true` starts a run only for a message that mentions the user fl0 acts as. Defaults to `false`."])),
  threadsOnly: Flag.default(false).meta(fieldHelp(["`true` starts a run only for a message in a thread. Defaults to `false`."])),
  prefix: z.string().min(1).optional().meta(fieldHelp(["Only messages that start with this word, such as `!build`. Left out, any message."], ["!build"])),
})

const Payload = z.object({
  room: z.string().describe("The room's id."),
  sender: z.string().describe("Who wrote the message, by username."),
  body: z.string().describe("The message's text."),
  msgId: z.string().describe("The message's id, to reply or react to it."),
  threadRoot: z.string().optional().describe("The id of the thread's first message, when the message is in a thread."),
})

function wanted(message: Message, bot: { _id: string; username: string }, cfg: z.infer<typeof Config>, edited = false): message is Message & { msg: string } {
  if (message.u._id === bot._id || message.t || Boolean(message.editedAt) !== edited || typeof message.msg !== "string" || !message.msg) return false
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

type Listener = {
  onMessage?: (message: Message, room: string, bot: { _id: string; username: string }) => void
  onChange?: (message: Message, room: string, bot: { _id: string; username: string }) => void
}

// Listens in one room on the shared stream until stopped; a wrong room is reported without waiting for the first message.
function listen(name: string, client: () => Promise<RocketChatClient>, options: StreamOptions, roomRef: string, listener: Listener): () => void {
  let stopped = false
  const onError = (error: unknown) => options.onError(name, error)
  const target = async () => {
    const c = await client()

    return { room: await c.room(roomRef), bot: await c.me() }
  }
  let resolved: ReturnType<typeof target> | undefined
  const ready = () => {
    resolved ??= target()
    resolved.catch(() => (resolved = undefined))

    return resolved
  }
  ready().catch(onError)
  const handle = (call?: Listener["onMessage"]) => call && (async (message: Message) => {
    const { room, bot } = await ready()
    if (!stopped && message.rid === room) call(message, room, bot)
  })
  const unsubscribe = options.hub.subscribe({
    onMessage: handle(listener.onMessage) ?? (() => {}),
    ...(listener.onChange && { onChange: handle(listener.onChange) }),
    onError,
    // The stream pushes each new message and change, so there is nothing to catch up on.
    onReconnect: () => {},
  })

  return () => {
    stopped = true
    unsubscribe()
  }
}

const toPayload = (message: Message & { msg: string }, room: string) => ({
  room, sender: message.u.username ?? message.u._id, body: message.msg, msgId: message._id, ...(message.tmid && { threadRoot: message.tmid }),
})

function messageReceived(client: () => Promise<RocketChatClient>, options: StreamOptions): TriggerDef<typeof Config, typeof Payload> {
  return {
    config: Config,
    payload: Payload,
    watch(raw, fire) {
      const cfg = Config.parse(raw)

      return listen("message.received", client, options, cfg.room, {
        onMessage: (message, room, bot) => {
          if (wanted(message, bot, cfg)) fire(Payload.parse(toPayload(message, room)))
        },
      })
    },
  }
}

// How many edits and messages a watcher remembers, so a long-lived one doesn't grow without end.
const REMEMBERED = 2000

function remember<V>(map: Map<string, V>, key: string, value: V) {
  map.delete(key)
  map.set(key, value)
  if (map.size > REMEMBERED) map.delete(map.keys().next().value!)
}

const EditedPayload = Payload.extend({ editedAt: z.string().describe("When it was edited, as an ISO time.") })

const iso = (v: unknown) => {
  const ms = time(v)

  return ms === undefined || Number.isNaN(ms) ? "" : new Date(ms).toISOString()
}

// Fires with the new text, through the same filters as message.received, so a corrected command is taken up.
function messageEdited(client: () => Promise<RocketChatClient>, options: StreamOptions): TriggerDef<typeof Config, typeof EditedPayload> {
  return {
    config: Config,
    payload: EditedPayload,
    watch(raw, fire) {
      const cfg = Config.parse(raw)
      const seen = new Map<string, true>()

      return listen("message.edited", client, options, cfg.room, {
        onChange: (message, room, bot) => {
          if (!justEdited(message) || !wanted(message, bot, cfg, true)) return
          const editedAt = iso(message.editedAt)
          const key = `${message._id}:${editedAt}`
          if (seen.has(key)) return
          remember(seen, key, true)
          fire(EditedPayload.parse({ ...toPayload(message, room), editedAt }))
        },
      })
    },
  }
}

const ReactionConfig = z.object({
  room: RoomRef.describe("The room to listen in, as #name or its id."),
  emoji: z.string().min(1).optional().meta(fieldHelp(["Only this reaction, with or without colons, such as `white_check_mark`. Left out, any."], ["white_check_mark"])),
  mineOnly: Flag.default(false).meta(fieldHelp(["`true` starts a run only for a reaction to one of fl0's own messages, such as a question it asked. Defaults to `false`."])),
})

const ReactionPayload = Payload.extend({
  sender: z.string().describe("Who reacted, by username."),
  emoji: z.string().describe("The reaction, with colons, such as :+1:."),
  author: z.string().describe("Who wrote the message reacted to, by username."),
  body: z.string().describe("The text of the message reacted to."),
  msgId: z.string().describe("The id of the message reacted to."),
})

const colons = (emoji: string) => `:${emoji.replace(/^:|:$/g, "")}:`
const reactionsOf = (message: Message) =>
  new Set(Object.entries(message.reactions ?? {}).flatMap(([emoji, r]) => r.usernames.map(u => `${emoji} ${u}`)))

// Reactions carry no time, so a message is learned when it arrives or first changes, and only reactions added after that fire.
function reactionAdded(client: () => Promise<RocketChatClient>, options: StreamOptions): TriggerDef<typeof ReactionConfig, typeof ReactionPayload> {
  return {
    config: ReactionConfig,
    payload: ReactionPayload,
    watch(raw, fire) {
      const cfg = ReactionConfig.parse(raw)
      const emoji = cfg.emoji && colons(cfg.emoji)
      const known = new Map<string, Set<string>>()

      return listen("reaction.added", client, options, cfg.room, {
        onMessage: message => remember(known, message._id, reactionsOf(message)),
        onChange: (message, room, bot) => {
          const before = known.get(message._id)
          const now = reactionsOf(message)
          remember(known, message._id, now)
          if (!before || (cfg.mineOnly && message.u._id !== bot._id)) return
          for (const pair of now) {
            if (before.has(pair)) continue
            const [reacted, username] = pair.split(" ") as [string, string]
            if (username === bot.username || (emoji && reacted !== emoji)) continue
            fire(ReactionPayload.parse({
              room, sender: username, emoji: reacted, author: message.u.username ?? message.u._id, body: message.msg ?? "", msgId: message._id,
              ...(message.tmid && { threadRoot: message.tmid }),
            }))
          }
        },
      })
    },
  }
}

export function rocketChatTriggers(client: () => Promise<RocketChatClient>, options: StreamOptions) {
  return {
    "message.received": messageReceived(client, options),
    "message.edited": messageEdited(client, options),
    "reaction.added": reactionAdded(client, options),
  }
}
