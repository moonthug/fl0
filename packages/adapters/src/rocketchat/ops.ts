import { createHash } from "node:crypto"
import { fieldHelp } from "@fl0/graph"
import { z } from "zod"
import type { OpDef } from "../adapter.ts"
import { RoomRef, type RocketChatClient } from "./client.ts"

const op = <I extends z.ZodType, O extends z.ZodType>(def: OpDef<I, O>) => def

const Sent = z.object({ msgId: z.string() })

// Rocket.Chat takes a message id from its sender, so the one made from the key finds what an earlier attempt sent.
const idOf = (key: string) => `fl0${createHash("sha256").update(key).digest("hex").slice(0, 21)}`
// A shortcode, as Rocket.Chat names its emoji; the colons are optional.
const Emoji = z.string().regex(/^:?[\w+-]+:?$/, "an emoji shortcode, such as white_check_mark").transform(e => `:${e.replace(/^:|:$/g, "")}:`)

// A list of pictures, given as JSON since an op's inputs are text.
const Images = z.preprocess(value => {
  if (typeof value !== "string") return value
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}, z.array(z.object({ name: z.string(), url: z.url() })))

// Rocket.Chat renders Markdown itself, so text is sent as it is.
export function rocketChatOps(client: () => Promise<RocketChatClient>) {
  return {
    sendMessage: op({
      effect: "keyed",
      input: z.object({
        room: RoomRef,
        text: z.string().min(1).meta(fieldHelp(["The message, in Markdown, filled in from `{{…}}` templates.", "`Build of {{trigger.issue.key}} is ready: {{nodes.pr.output.url}}`"], ["Build of {{trigger.issue.key}} is ready: {{nodes.pr.output.url}}"])),
        images: Images.optional().meta(fieldHelp(["Pictures shown under the text: a list of `{ name, url }`, such as itsaplan's attachImages gives.", "Each url must open without signing in, as Rocket.Chat shows the picture from it."], ["{{nodes.attach.output.images}}"])),
      }),
      output: Sent,
      async run({ room, text, images }, { key, signal }) {
        const c = await client()
        const rid = await c.room(room)
        const id = idOf(key)
        const sent = await c.findMessage(id, signal)
        return { msgId: (sent ?? (await c.send(rid, text, undefined, { id, images, signal })))._id }
      },
    }),

    // Posts in the message's thread, or starts one on it, so a Run's messages stay together.
    reply: op({
      effect: "keyed",
      input: z.object({
        room: RoomRef,
        msgId: z.string().min(1).meta(fieldHelp(["The id of the message to reply to, such as message.received's `{{trigger.msgId}}`.", "A message already in a thread is answered in that thread."], ["{{trigger.msgId}}"])),
        text: z.string().min(1).meta(fieldHelp(["The reply, in Markdown, filled in from `{{…}}` templates."], ["On it: {{nodes.pr.output.url}}"])),
      }),
      output: Sent,
      async run({ room, msgId, text }, { key, signal }) {
        const c = await client()
        const rid = await c.room(room)
        // A thread can't be rooted on a message that is itself in a thread, so a reply joins that thread instead.
        const message = await c.getMessage(rid, msgId)
        const id = idOf(key)
        const sent = await c.findMessage(id, signal)
        return { msgId: (sent ?? (await c.send(rid, text, message.tmid ?? message._id, { id, signal })))._id }
      },
    }),

    // Lets a Flow read a thread's first message, e.g. to find the ticket a question was about; mine says the bot sent it.
    readMessage: op({
      effect: "read",
      input: z.object({ room: RoomRef, msgId: z.string().min(1).meta(fieldHelp(["The id of the message to read, such as message.received's `{{trigger.threadRoot}}`."], ["{{trigger.threadRoot}}"])) }),
      output: z.object({ sender: z.string(), body: z.string(), mine: z.boolean(), threadRoot: z.string().optional() }),
      async run({ room, msgId }) {
        const c = await client()
        const message = await c.getMessage(await c.room(room), msgId)
        const sender = message.u.username ?? message.u._id
        return { sender, body: message.msg ?? "", mine: message.u._id === c.userId, ...(message.tmid && { threadRoot: message.tmid }) }
      },
    }),

    // Returns the id of the message reacted to, as chat.react gives none of its own.
    react: op({
      effect: "idempotent",
      input: z.object({
        room: RoomRef,
        msgId: z.string().min(1).meta(fieldHelp(["The id of the message to react to, such as `{{trigger.msgId}}`."], ["{{trigger.msgId}}"])),
        emoji: Emoji.meta(fieldHelp(["The emoji's shortcode, with or without colons, such as `white_check_mark` or `:eyes:`."], ["white_check_mark"])),
      }),
      output: Sent,
      async run({ room, msgId, emoji }) {
        const c = await client()
        await c.getMessage(await c.room(room), msgId)
        await c.react(msgId, emoji)
        return { msgId }
      },
    }),
  }
}
