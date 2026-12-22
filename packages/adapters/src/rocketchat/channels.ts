import { HumanOptions, readReply, fieldHelp, type HumanAnswer } from "@fl0/graph"
import { z } from "zod"
import type { AskRef, ChannelDef } from "../adapter.ts"
import { couldNotRead, optionsText } from "../channels/options.ts"
import { RoomRef, type Message, type RocketChatAppClient, type RocketChatClient } from "./client.ts"
import type { StreamHub } from "./stream.ts"

const Config = z.object({ room: RoomRef.meta(fieldHelp(["The room to ask in, as `#name` or its id, such as `#builds`. A reply in the question's thread answers."], ["#builds"])) })

// Kept on the run, so it must stay plain JSON; options come along so a reply can be read against them.
const Ref = z.object({ roomId: z.string(), msgId: z.string(), options: HumanOptions.optional(), app: z.literal(true).optional() })

// The fl0 App's reply after a click carries { value, by } in a block whose id starts with this, as the App's answer() writes it.
const ANSWER_BLOCK = "fl0.answer:"
const AppAnswer = z.object({ value: z.union([z.string(), z.record(z.string(), z.string())]), by: z.string().min(1) })

const shown = (answer: HumanAnswer) => (typeof answer === "string" ? answer : Array.isArray(answer) ? answer.join(", ") || "none" : Object.entries(answer).map(([k, v]) => `${k}: ${v}`).join(", "))

function appAnswer(message: Message) {
  for (const block of message.blocks ?? []) {
    if (typeof block?.blockId !== "string" || !block.blockId.startsWith(ANSWER_BLOCK)) continue
    try {
      const parsed = AppAnswer.safeParse(JSON.parse(block.blockId.slice(ANSWER_BLOCK.length)))
      if (parsed.success) return parsed.data
    } catch {}
  }
  return undefined
}

// Asks in a room; the first reply in the question's thread from anyone but fl0 answers it.
function rocketChatChannel(client: () => Promise<RocketChatClient>, app: () => Promise<RocketChatAppClient | undefined>, hub: StreamHub, onError: (error: unknown) => void): ChannelDef<typeof Config> {
  // Best effort: the answer stands whether or not the App could take its buttons away.
  const closeInApp = async (roomId: string, msgId: string, note: string) => {
    try {
      await (await app())?.close({ roomId, msgId, note })
    } catch (error) {
      onError(error)
    }
  }
  return {
    config: Config,
    // Lists any choices, then reads the typed reply against them: see readReply for one it can't read.
    // With options and the fl0 App, the App posts the question with buttons; a typed reply still answers.
    async ask({ question, options, config }) {
      // The App has no checkboxes, so a pick is asked as a numbered list to reply to.
      const a = options && options.kind !== "pick" && (await app())
      if (a) return { ...(await a.ask({ room: config.room, question, options })), options, app: true }
      const c = await client()
      const roomId = await c.room(config.room)
      const sent = await c.send(roomId, `${question}\n\n${optionsText(options)}Reply in this thread to answer.`)
      return { roomId, msgId: sent._id, ...(options && { options }) }
    },
    listen(asks, answered) {
      const open = new Map<string, { ref: AskRef; roomId: string; options?: HumanOptions; app?: true }>()
      for (const ask of asks) {
        const ref = Ref.safeParse(ask)
        if (ref.success) open.set(ref.data.msgId, { ref: ask, roomId: ref.data.roomId, options: ref.data.options, app: ref.data.app })
      }
      // Takes the message as the answer if it is the first reply in an open question's thread from a person, or from the App after a click.
      const consider = async (c: RocketChatClient, message: Message, live: boolean) => {
        if (!message.tmid || message.t) return
        const question = open.get(message.tmid)
        if (!question || question.roomId !== message.rid) return
        // fl0's own notes carry no answer block, so they never answer; the App already kept a click to the options.
        if (message.u._id === c.userId) {
          const carried = appAnswer(message)
          if (!carried) return
          open.delete(message.tmid)
          answered(question.ref, carried.value, carried.by)
          return
        }
        if (typeof message.msg !== "string" || !message.msg) return
        const reply = readReply(question.options, message.msg)
        // An unreadable reply leaves the question open; only a live one is told, as catch-up may meet it again.
        if (!reply.ok) {
          if (live) await c.send(message.rid, couldNotRead(reply.problem, question.options), message.tmid)
          return
        }
        // Taken before the name lookup, so a second reply can't answer too.
        open.delete(message.tmid)
        const by = await c.userName(message.u._id, message.u.username ?? message.u._id)
        answered(question.ref, reply.answer, by)
        // The engine doesn't close the ask on the channel that answered, so the App's buttons would stay live for a late click.
        if (question.app) await closeInApp(question.roomId, message.tmid, `✅ ${shown(reply.answer)}, answered by ${by}`)
      }
      // Reads each open thread, so a reply sent before listening, or while the stream was down, still answers.
      const catchUp = async () => {
        const c = await client()
        for (const msgId of [...open.keys()]) {
          for await (const message of c.threadMessages(msgId)) {
            await consider(c, message, false)
            if (!open.has(msgId)) break
          }
        }
      }
      let caughtUp: Promise<void> | undefined
      // A failed catch-up is tried again on the next reconnect or message; it rereads the threads, so nothing is lost meanwhile.
      const ensureCaughtUp = async () => {
        caughtUp ??= catchUp()
        await caughtUp.catch(error => {
          caughtUp = undefined
          throw error
        })
      }
      return hub.subscribe({
        onReconnect: async () => {
          caughtUp = undefined
          if (open.size) await ensureCaughtUp()
        },
        onMessage: async message => {
          if (!open.size) return
          await ensureCaughtUp()
          await consider(await client(), message, true)
        },
        onError,
      })
    },
    // The App takes the buttons away; if it can't, the note in the thread still says the question is closed.
    async close(ref, note) {
      const { roomId, msgId, app: viaApp } = Ref.parse(ref)
      if (viaApp) await closeInApp(roomId, msgId, note)
      await (await client()).send(roomId, note, msgId)
    },
  }
}

export function rocketChatChannels(client: () => Promise<RocketChatClient>, app: () => Promise<RocketChatAppClient | undefined>, hub: StreamHub, onError: (error: unknown) => void) {
  return { rocketchat: rocketChatChannel(client, app, hub, onError) }
}
