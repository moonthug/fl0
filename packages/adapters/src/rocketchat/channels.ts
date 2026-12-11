import { z } from "zod"
import type { AskRef, ChannelDef } from "../adapter.ts"
import { RoomRef, type Message, type RocketChatClient } from "./client.ts"
import type { StreamHub } from "./stream.ts"

const Config = z.object({ room: RoomRef })

// Kept on the run, so it must stay plain JSON.
const Ref = z.object({ roomId: z.string(), msgId: z.string() })

// Asks in a room; the first reply in the question's thread from anyone but fl0 answers it.
function rocketChatChannel(client: () => Promise<RocketChatClient>, hub: StreamHub, onError: (error: unknown) => void): ChannelDef<typeof Config> {
  return {
    config: Config,
    async ask({ question, config }) {
      const c = await client()
      const roomId = await c.room(config.room)
      const sent = await c.send(roomId, `${question}\n\nReply in this thread to answer.`)
      return { roomId, msgId: sent._id }
    },
    listen(asks, answered) {
      const open = new Map<string, { ref: AskRef; roomId: string }>()
      for (const ask of asks) {
        const ref = Ref.safeParse(ask)
        if (ref.success) open.set(ref.data.msgId, { ref: ask, roomId: ref.data.roomId })
      }
      // Takes the message as the answer if it is the first reply from a person in an open question's thread.
      const consider = async (c: RocketChatClient, message: Message) => {
        if (!message.tmid || message.t || message.u._id === c.userId || typeof message.msg !== "string" || !message.msg) return
        const question = open.get(message.tmid)
        if (!question || question.roomId !== message.rid) return
        // Taken before the name lookup, so a second reply can't answer too.
        open.delete(message.tmid)
        answered(question.ref, message.msg, await c.userName(message.u._id, message.u.username ?? message.u._id))
      }
      // Reads each open thread, so a reply sent before listening, or while the stream was down, still answers.
      const catchUp = async () => {
        const c = await client()
        for (const msgId of [...open.keys()]) {
          for await (const message of c.threadMessages(msgId)) {
            await consider(c, message)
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
          await consider(await client(), message)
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
