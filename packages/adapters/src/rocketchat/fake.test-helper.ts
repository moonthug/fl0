import type { Socket } from "./client.ts"

// An in-memory Rocket.Chat server behind a fetch-compatible handler and a DDP socket factory, so the adapter runs without a network.
export interface FakeCall {
  method: string
  path: string
  query: Record<string, string>
  body?: unknown
  userId: string | null
  authToken: string | null
}

export interface FakeMessage {
  _id: string
  rid: string
  msg: string
  u: { _id: string; username: string }
  ts: string
  _updatedAt: string
  tmid?: string
  tcount?: number
  t?: string
  editedAt?: string
  mentions?: { _id: string; username: string }[]
  reactions?: Record<string, { usernames: string[] }>
  blocks?: Record<string, unknown>[]
  attachments?: { title: string; title_link: string; image_url: string }[]
}

export const FAKE_TOKEN = "rc_fake_secret_token"
export const FAKE_USER_ID = "fl0BotUserId"
export const FAKE_APP_SECRET = "fake_app_shared_secret"
export const FAKE_APP_PATH = "/api/apps/private/appId123/hash456"

class FakeSocket implements Socket {
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  open = true
  subscribed = false
  readonly sent: Record<string, unknown>[] = []

  constructor(readonly url: string, private readonly server: { frame(socket: FakeSocket, frame: Record<string, unknown>): void }) {
    void Promise.resolve().then(() => this.open && this.onopen?.())
  }

  send(data: string) {
    if (!this.open) throw new Error("socket is closed")
    const frame = JSON.parse(data) as Record<string, unknown>
    this.sent.push(frame)
    void Promise.resolve().then(() => this.open && this.server.frame(this, frame))
  }

  // The server side of a frame, delivered as a real socket would: later, and only while open.
  push(frame: Record<string, unknown>) {
    void Promise.resolve().then(() => this.open && this.onmessage?.({ data: JSON.stringify(frame) }))
  }

  close() {
    if (!this.open) return
    this.open = false
    void Promise.resolve().then(() => this.onclose?.())
  }
}

export function fakeRocketChat() {
  const bot = { _id: FAKE_USER_ID, username: "fl0" }
  const rooms = { plain: "RoomPlain00000001", other: "RoomOther00000001" }
  const names: Record<string, string> = { fl0: rooms.plain, other: rooms.other }
  const realNames = new Map<string, string>()
  const usernames = new Map<string, string>([[bot._id, bot.username]])
  const messages: FakeMessage[] = []
  const calls: FakeCall[] = []
  const sockets: FakeSocket[] = []
  let seq = 0
  // Set to make every request answer with this status, as a broken or unauthorised server would.
  let failWith: number | undefined
  // The fl0 App's endpoints: what they were sent, and a status to fail with.
  const appCalls: { path: string; body: unknown; secret: string | null }[] = []
  let appFailWith: number | undefined

  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
  const bad = (error: string, errorType = "error-invalid-params") => json(400, { success: false, error, errorType })

  const user = (id: string) => ({ _id: id, username: usernames.get(id) ?? id })
  const live = () => sockets.filter(s => s.open && s.subscribed)
  const broadcast = (m: FakeMessage) => {
    for (const s of live()) s.push({ msg: "changed", collection: "stream-room-messages", id: "id", fields: { eventName: "__my_messages__", args: [structuredClone(m)] } })
  }

  // Like the real server, a change stamps _updatedAt and sends the whole message again.
  const changed = (m: FakeMessage) => {
    m._updatedAt = new Date(++seq * 1000).toISOString()
    broadcast(m)
  }

  const append = (rid: string, userId: string, msg: string, extra: Partial<FakeMessage> = {}) => {
    const ts = new Date(++seq * 1000).toISOString()
    // A real server stamps _updatedAt on insert, a few ms after ts.
    const m: FakeMessage = { _id: `msg${seq}`, rid, msg, u: user(userId), ts, _updatedAt: new Date(seq * 1000 + 7).toISOString(), ...extra }
    messages.push(m)
    broadcast(m)
    // Rocket.Chat sends the thread's root again with its new reply count, as it does on any change to a message.
    const root = m.tmid && messages.find(r => r._id === m.tmid)
    if (root) {
      root.tcount = (root.tcount ?? 0) + 1
      root._updatedAt = new Date(++seq * 1000).toISOString()
      broadcast(root)
    }
    return m._id
  }

  const frame = (socket: FakeSocket, f: Record<string, unknown>) => {
    if (f.msg === "connect") return socket.push({ msg: "connected", session: "s1" })
    if (f.msg === "method" && f.method === "login") {
      const resume = (f.params as { resume?: string }[] | undefined)?.[0]?.resume
      if (failWith || resume !== FAKE_TOKEN) {
        return socket.push({ msg: "result", id: f.id, error: { error: 403, reason: `You've been logged out by the server (token ${resume})`, errorType: "Meteor.Error" } })
      }
      return socket.push({ msg: "result", id: f.id, result: { id: bot._id, token: FAKE_TOKEN } })
    }
    if (f.msg === "sub" && f.name === "stream-room-messages") {
      socket.subscribed = true
      return socket.push({ msg: "ready", subs: [f.id] })
    }
  }

  const handler = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)
    const path = url.pathname
    const method = (init.method ?? "GET").toUpperCase()
    const headers = new Headers(init.headers)
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    const query = Object.fromEntries(url.searchParams)
    if (path.startsWith(`${FAKE_APP_PATH}/`) && method === "POST") {
      appCalls.push({ path: path.slice(FAKE_APP_PATH.length), body, secret: headers.get("x-fl0-secret") })
      if (headers.get("x-fl0-secret") !== FAKE_APP_SECRET) return json(401, { error: "missing or wrong X-Fl0-Secret" })
      if (appFailWith) return json(appFailWith, { error: "the App failed" })
      if (path.endsWith("/ask")) {
        const { room, question } = body as { room: string; question: string }
        const rid = room.startsWith("#") ? names[room.slice(1)] : room
        if (!rid) return json(404, { error: `no room ${room}` })
        return json(200, { roomId: rid, msgId: append(rid, bot._id, question, { blocks: [{ type: "actions", elements: [] }] }) })
      }
      if (path.endsWith("/close")) return json(200, { ok: true })
      return json(404, {})
    }
    calls.push({ method, path, query, body, userId: headers.get("x-user-id"), authToken: headers.get("x-auth-token") })

    if (failWith) return json(failWith, { success: false, status: "error", error: `Invalid token ${FAKE_TOKEN}`, errorType: "error-unauthorized" })
    if (headers.get("x-user-id") !== bot._id || headers.get("x-auth-token") !== FAKE_TOKEN) {
      return json(401, { status: "error", message: "You must be logged in to do this." })
    }

    if (path === "/api/v1/me" && method === "GET") return json(200, { ...bot, success: true })

    if (path === "/api/v1/rooms.info" && method === "GET") {
      const rid = query.roomId ? Object.values(rooms).find(id => id === query.roomId) : names[query.roomName ?? ""]
      return rid ? json(200, { room: { _id: rid, name: query.roomName ?? Object.keys(names).find(n => names[n] === rid) }, success: true }) : bad("The required \"roomId\" or \"roomName\" param provided does not match any channel", "error-room-not-found")
    }

    if (path === "/api/v1/users.info" && method === "GET") {
      const id = query.userId ?? ""
      if (!usernames.has(id)) return bad("User not found.", "error-invalid-user")
      return json(200, { user: { _id: id, username: usernames.get(id), ...(realNames.has(id) && { name: realNames.get(id) }) }, success: true })
    }

    if (path === "/api/v1/chat.getMessage" && method === "GET") {
      const m = messages.find(x => x._id === query.msgId)
      return m ? json(200, { message: m, success: true }) : bad("Message not found", "error-not-allowed")
    }

    if (path === "/api/v1/chat.sendMessage" && method === "POST") {
      const { _id, rid, msg, tmid, attachments } = (body as { message: Pick<FakeMessage, "rid" | "msg" | "tmid" | "attachments"> & { _id?: string } }).message
      if (!Object.values(rooms).includes(rid)) return bad("Room not found", "error-invalid-room")
      // A sender may choose the id; one already taken is refused, so a test sees a double send fail.
      if (_id && messages.some(m => m._id === _id)) return bad("Message already exists", "error-duplicate-id")
      const id = append(rid, bot._id, msg, { ...(tmid && { tmid }), ...(_id && { _id }), ...(attachments && { attachments }) })
      return json(200, { message: messages.find(m => m._id === id), success: true })
    }

    if (path === "/api/v1/chat.react" && method === "POST") {
      const { messageId, emoji, shouldReact } = body as { messageId: string; emoji: string; shouldReact?: boolean }
      const m = messages.find(x => x._id === messageId)
      if (!m) return bad("Message not found", "error-not-allowed")
      // Without shouldReact the real server toggles: a second call takes the reaction off.
      const reactions = (m.reactions ??= {})
      const has = reactions[emoji]?.usernames.includes(bot.username) ?? false
      if (shouldReact ?? !has) reactions[emoji] = { usernames: [...new Set([...(reactions[emoji]?.usernames ?? []), bot.username])] }
      else if (reactions[emoji]) {
        reactions[emoji].usernames = reactions[emoji].usernames.filter(u => u !== bot.username)
        if (!reactions[emoji].usernames.length) delete reactions[emoji]
      }
      changed(m)
      return json(200, { success: true })
    }

    // Oldest first, a page at a time, as count and offset ask.
    if (path === "/api/v1/chat.getThreadMessages" && method === "GET") {
      const thread = messages.filter(m => m.tmid === query.tmid)
      const offset = Number(query.offset ?? 0)
      const count = Number(query.count ?? 50)
      return json(200, { messages: thread.slice(offset, offset + count), count: Math.min(count, Math.max(0, thread.length - offset)), offset, total: thread.length, success: true })
    }

    return json(404, { success: false, error: `no route ${method} ${path}` })
  }

  return {
    fetch: handler as typeof fetch,
    socket: (url: string): Socket => {
      const s = new FakeSocket(url, { frame })
      sockets.push(s)
      return s
    },
    url: "https://chat.fake",
    appUrl: `https://chat.fake${FAKE_APP_PATH}`,
    appCalls,
    appFail: (status: number | undefined) => void (appFailWith = status),
    // The App's reply in the thread after a click, posted as the bot with the answer in its block.
    appAnswer: (tmid: string, value: unknown, by: string, room = rooms.plain) =>
      append(room, bot._id, `✅ answered by ${by}`, { tmid, blocks: [{ type: "section", blockId: `fl0.answer:${JSON.stringify({ value, by })}`, text: { type: "mrkdwn", text: "✅" } }] }),
    userId: bot._id,
    token: FAKE_TOKEN,
    bot,
    rooms,
    calls,
    messages,
    sockets,
    // A message from someone in a room, as a Rocket.Chat client would send it.
    postAs: (userId: string, msg: string, room = rooms.plain, extra: Partial<FakeMessage> = {}) => {
      if (!usernames.has(userId)) usernames.set(userId, userId.toLowerCase())
      return append(room, userId, msg, extra)
    },
    // A reply in the thread under `tmid`.
    replyInThread: (userId: string, tmid: string, msg: string, room = rooms.plain) => {
      if (!usernames.has(userId)) usernames.set(userId, userId.toLowerCase())
      return append(room, userId, msg, { tmid })
    },
    // Changes a message's text and sends it again, marked edited.
    edit: (msgId: string, msg: string) => {
      const m = messages.find(x => x._id === msgId)!
      m.msg = msg
      m.editedAt = m._updatedAt = new Date(++seq * 1000).toISOString()
      broadcast(m)
    },
    // Someone else's reaction, emoji with colons, as the server stores it.
    reactAs: (userId: string, msgId: string, emoji: string) => {
      if (!usernames.has(userId)) usernames.set(userId, userId.toLowerCase())
      const m = messages.find(x => x._id === msgId)!
      const username = usernames.get(userId)!
      const reactions = (m.reactions ??= {})
      reactions[emoji] = { usernames: [...new Set([...(reactions[emoji]?.usernames ?? []), username])] }
      changed(m)
    },
    setName: (userId: string, name: string) => void realNames.set(userId, name),
    setUsername: (userId: string, username: string) => void usernames.set(userId, username),
    // The server pings; a live client answers pong.
    ping: () => live().forEach(s => s.push({ msg: "ping" })),
    // Closes every open socket from the server's side, as a restart or a network drop would.
    drop: () => sockets.filter(s => s.open).forEach(s => s.close()),
    openSockets: () => sockets.filter(s => s.open).length,
    fail: (status: number | undefined) => void (failWith = status),
  }
}

export type FakeRocketChat = ReturnType<typeof fakeRocketChat>
