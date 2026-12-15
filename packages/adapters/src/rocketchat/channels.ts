import { HumanOptions, readReply } from "@fl0/graph"
import { z } from "zod"
import type { AskRef, ChannelDef } from "../adapter.ts"
import { couldNotRead, optionsText } from "../channels/options.ts"
import { RoomRef, type Message, type RocketChatClient } from "./client.ts"
import type { StreamHub } from "./stream.ts"

const Config = z.object({ room: RoomRef })

// Kept on the run, so it must stay plain JSON; options come along so a reply can be read against them.
const Ref = z.object({ roomId: z.string(), msgId: z.string(), options: HumanOptions.optional() })

// Asks in a room; the first reply in the question's thread from anyone but fl0 answers it.
function rocketChatChannel(client: () => Promise<RocketChatClient>, hub: StreamHub, onError: (error: unknown) => void): ChannelDef<typeof Config> {
  return {
    config: Config,
    // Lists any choices, then reads the typed reply against them: see readReply for one it can't read.
    async ask({ question, options, config }) {
      const c = await client()
      const roomId = await c.room(config.room)
      const sent = await c.send(roomId, `${question}\n\n${optionsText(options)}Reply in this thread to answer.`)
      return { roomId, msgId: sent._id, ...(options && { options }) }
    },
    listen(asks, answered) {
      const open = new Map<string, { ref: AskRef; roomId: string; options?: HumanOptions }>()
      for (const ask of asks) {
        const ref = Ref.safeParse(ask)
        if (ref.success) open.set(ref.data.msgId, { ref: ask, roomId: ref.data.roomId, options: ref.data.options })
      }
      // Takes the message as the answer if it is the first reply from a person in an open question's thread.
      const consider = async (c: RocketChatClient, message: Message, live: boolean) => {
        if (!message.tmid || message.t || message.u._id === c.userId || typeof message.msg !== "string" || !message.msg) return
        const question = open.get(message.tmid)
        if (!question || question.roomId !== message.rid) return
        const reply = readReply(question.options, message.msg)
        // An unreadable reply leaves the question open; only a live one is told, as catch-up may meet it again.
        if (!reply.ok) {
          if (live) await c.send(message.rid, couldNotRead(reply.problem), message.tmid)
          return
        }
        // Taken before the name lookup, so a second reply can't answer too.
        open.delete(message.tmid)
        answered(question.ref, reply.answer, await c.userName(message.u._id, message.u.username ?? message.u._id))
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
    async close(ref, note) {
      const { roomId, msgId } = Ref.parse(ref)
      await (await client()).send(roomId, note, msgId)
    },
  }
}

export function rocketChatChannels(client: () => Promise<RocketChatClient>, hub: StreamHub, onError: (error: unknown) => void) {
  return { rocketchat: rocketChatChannel(client, hub, onError) }
}
