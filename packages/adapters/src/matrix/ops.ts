import { Marked, type Tokens } from "marked"
import { z } from "zod"
import type { OpDef } from "../adapter.ts"
import { RoomRef, relation, type MatrixClient } from "./client.ts"

const op = <I extends z.ZodType, O extends z.ZodType>(def: OpDef<I, O>) => def

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

// Raw HTML in the Markdown is shown as text, so a message can't inject markup into the room.
const markdown = new Marked({ gfm: true, breaks: true, renderer: { html: ({ text }) => escape(text) } })

// The body is the fallback for clients without HTML, so it drops the Markdown syntax but keeps link targets.
const plain = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    space: () => "",
    paragraph({ tokens }) {
      return `${this.parser.parseInline(tokens)}\n\n`
    },
    heading({ tokens }) {
      return `${this.parser.parseInline(tokens)}\n\n`
    },
    blockquote({ tokens }) {
      return `${this.parser.parse(tokens).trim().replace(/^/gm, "> ")}\n\n`
    },
    code: ({ text }) => `${text}\n\n`,
    hr: () => "---\n\n",
    list({ ordered, start, items }) {
      const first = typeof start === "number" ? start : 1
      const lines = items.map((item, i) => `${ordered ? `${first + i}.` : "-"} ${this.parser.parse(item.tokens).trim()}`)
      return `${lines.join("\n")}\n\n`
    },
    checkbox: ({ checked }) => (checked ? "[x] " : "[ ] "),
    table({ header, rows }) {
      const row = (cells: Tokens.TableCell[]) => cells.map(c => this.parser.parseInline(c.tokens)).join(" | ")
      return `${[row(header), ...rows.map(row)].join("\n")}\n\n`
    },
    strong({ tokens }) {
      return this.parser.parseInline(tokens)
    },
    em({ tokens }) {
      return this.parser.parseInline(tokens)
    },
    del({ tokens }) {
      return this.parser.parseInline(tokens)
    },
    codespan: ({ text }) => text,
    br: () => "\n",
    link({ href, tokens }) {
      const text = this.parser.parseInline(tokens)
      return text === href ? href : `${text} (${href})`
    },
    image: ({ href, text }) => (text ? `${text} (${href})` : href),
    html: ({ text }) => text,
    text(token) {
      return "tokens" in token && token.tokens ? this.parser.parseInline(token.tokens) : token.text
    },
  },
})

export function messageContent(md: string) {
  return {
    msgtype: "m.text",
    body: (plain.parse(md, { async: false }) as string).replace(/\n{3,}/g, "\n\n").trim(),
    format: "org.matrix.custom.html",
    formatted_body: (markdown.parse(md, { async: false }) as string).trim(),
  }
}

const Room = RoomRef
const Sent = z.object({ eventId: z.string() })

export function matrixOps(client: () => Promise<MatrixClient>) {
  return {
    sendMessage: op({
      input: z.object({ room: Room, markdown: z.string().min(1) }),
      output: Sent,
      async run({ room, markdown }) {
        const c = await client()
        return { eventId: await c.send(await c.room(room), "m.room.message", messageContent(markdown)) }
      },
    }),

    // Posts in the event's thread, or starts one on it, so a Run's messages stay together.
    reply: op({
      input: z.object({ room: Room, eventId: z.string().min(1), markdown: z.string().min(1) }),
      output: Sent,
      async run({ room, eventId, markdown }) {
        const c = await client()
        const roomId = await c.room(room)
        // A thread can't be rooted on an event that is itself in a thread, so a reply joins that thread instead.
        const root = relation((await c.event(roomId, eventId)).content).threadRoot ?? eventId
        const content = {
          ...messageContent(markdown),
          // is_falling_back with m.in_reply_to lets clients without threads show it as a plain reply.
          "m.relates_to": { rel_type: "m.thread", event_id: root, is_falling_back: true, "m.in_reply_to": { event_id: eventId } },
        }
        return { eventId: await c.send(roomId, "m.room.message", content) }
      },
    }),

    // Lets a Flow read a thread's first message, e.g. to find the ticket a question was about; mine says the bot sent it.
    readMessage: op({
      input: z.object({ room: Room, eventId: z.string().min(1) }),
      output: z.object({ sender: z.string(), body: z.string(), mine: z.boolean(), threadRoot: z.string().optional() }),
      async run({ room, eventId }) {
        const c = await client()
        const roomId = await c.room(room)
        const event = await c.event(roomId, eventId)
        if (typeof event.content.body !== "string") throw new Error(`event ${eventId} in ${roomId} is not a text message`)
        const { threadRoot } = relation(event.content)
        const mine = event.sender === (await c.whoami())

        return { sender: event.sender, body: event.content.body, mine, ...(threadRoot && { threadRoot }) }
      },
    }),

    react: op({
      input: z.object({ room: Room, eventId: z.string().min(1), key: z.string().min(1) }),
      output: Sent,
      async run({ room, eventId, key }) {
        const c = await client()
        const content = { "m.relates_to": { rel_type: "m.annotation", event_id: eventId, key } }
        return { eventId: await c.send(await c.room(room), "m.reaction", content) }
      },
    }),
  }
}
