import { z } from "zod"
import type { AskRef, ChannelDef } from "../adapter.ts"
import { RoomRef, relation, type MatrixClient, type SyncEvent } from "./client.ts"
import type { SyncHub } from "./sync.ts"

const Config = z.object({ room: RoomRef })

// Kept on the run, so it must stay plain JSON.
const Ref = z.object({ room: z.string(), eventId: z.string() })

const threadReply = (rootId: string, body: string) => ({
  msgtype: "m.text",
  body,
  "m.relates_to": { rel_type: "m.thread", event_id: rootId, is_falling_back: true, "m.in_reply_to": { event_id: rootId } },
})

// Asks in a room; the first reply in the question's thread from anyone but fl0 answers it.
function matrixChannel(client: () => Promise<MatrixClient>, hub: SyncHub, onError: (error: unknown) => void): ChannelDef<typeof Config> {
  return {
    config: Config,
    async ask({ question, config }) {
      const c = await client()
      const room = await c.room(config.room)
      const eventId = await c.send(room, "m.room.message", { msgtype: "m.text", body: `${question}\n\nReply in this thread to answer.` })
      return { room, eventId }
    },
    listen(asks, answered) {
      const open = new Map<string, { ref: AskRef; room: string }>()
      for (const ask of asks) {
        const ref = Ref.safeParse(ask)
        if (ref.success) open.set(ref.data.eventId, { ref: ask, room: ref.data.room })
      }
      // Takes the event as the answer if it is the first reply from a person in an open question's thread.
      const consider = async (c: MatrixClient, bot: string, room: string, event: SyncEvent) => {
        const body = event.content.body
        const rel = event.content["m.relates_to"] as { rel_type?: unknown } | undefined
        if (event.type !== "m.room.message" || event.sender === bot || typeof body !== "string" || rel?.rel_type === "m.replace") return
        const root = relation(event.content).threadRoot
        const question = root && open.get(root)
        if (!question || question.room !== room) return
        // Taken before the name lookup, so a second reply can't answer too.
        open.delete(root)
        answered(question.ref, body, await c.displayName(event.sender))
      }
      // Reads each thread once the loop has primed, so a reply sent before listening, or while fl0 was down, still answers.
      const catchUp = async (c: MatrixClient, bot: string, rooms?: Set<string>) => {
        for (const [root, { room }] of [...open]) {
          if (rooms && !rooms.has(room)) continue
          for await (const event of c.threadReplies(room, root)) {
            await consider(c, bot, room, event)
            if (!open.has(root)) break
          }
        }
      }
      let caughtUp: Promise<void> | undefined
      return hub.subscribe({
        onSync: async timelines => {
          if (!open.size) return
          const c = await client()
          const bot = await c.whoami()
          caughtUp ??= catchUp(c, bot)
          // A failed catch-up is tried again next sync; it rereads the threads, so nothing synced meanwhile is lost.
          await caughtUp.catch(error => {
            caughtUp = undefined
            throw error
          })
          // A limited sync skipped older messages, so a reply may be among them: the open threads there are read again.
          const limited = new Set(Object.entries(timelines).flatMap(([room, t]) => (t.limited ? [room] : [])))
          if (limited.size) await catchUp(c, bot, limited)
          for (const [room, { events }] of Object.entries(timelines)) {
            for (const event of events) await consider(c, bot, room, event)
          }
        },
        onError,
      })
    },
    async close(ref, note) {
      const { room, eventId } = Ref.parse(ref)
      await (await client()).send(room, "m.room.message", threadReply(eventId, note))
    },
  }
}

export function matrixChannels(client: () => Promise<MatrixClient>, hub: SyncHub, onError: (error: unknown) => void) {
  return { matrix: matrixChannel(client, hub, onError) }
}
