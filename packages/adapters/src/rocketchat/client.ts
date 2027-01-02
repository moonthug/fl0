import { fieldHelp } from "@fl0/graph"
import { z } from "zod"
import { CREDENTIALS_IN_URL, hasCredentials } from "../settings.ts"

// A #name is looked up on the server; anything else is taken as a room id.
export const RoomRef = z.string().regex(/^(#[^\s#]+|[A-Za-z0-9]+)$/, "a room #name or a room id").meta(fieldHelp(["The room, as `#name` or its id, such as `#builds`."], ["#builds"]))

export interface RocketChatConfig {
  url: string
  userId: string
  token: string
}

// Read on connect, never at import, so validate and tests run without the env vars.
export function resolveRocketChatConfig(env: Record<string, string | undefined>): RocketChatConfig {
  const url = env.FL0_ROCKETCHAT_URL?.trim()
  const userId = env.FL0_ROCKETCHAT_USER_ID?.trim()
  const token = env.FL0_ROCKETCHAT_TOKEN?.trim()
  const missing = [!url && "FL0_ROCKETCHAT_URL", !userId && "FL0_ROCKETCHAT_USER_ID", !token && "FL0_ROCKETCHAT_TOKEN"].filter(Boolean) as string[]
  if (missing.length) {
    const names = missing.length > 1 ? `${missing.slice(0, -1).join(", ")} and ${missing.at(-1)}` : missing[0]
    throw new Error(`the rocketchat adapter needs ${names} set in the environment, or adapters.rocketchat in fl0.yaml`)
  }
  // The url shows in every request's error, so a password in it would too; it is refused without being repeated.
  if (hasCredentials(url!)) throw new Error(`the rocketchat adapter's url ${CREDENTIALS_IN_URL}`)

  return { url: url!.replace(/\/+$/, ""), userId: userId!, token: token! }
}

export interface RocketChatAppConfig {
  // The App's endpoint base, …/api/apps/private/<appId>/<hash>, from its details page.
  url: string
  secret: string
}

// The fl0 App is optional: unset means plain-text questions, half set is a mistake worth stopping on.
export function resolveRocketChatAppConfig(env: Record<string, string | undefined>): RocketChatAppConfig | undefined {
  const url = env.FL0_ROCKETCHAT_APP_URL?.trim()
  const secret = env.FL0_ROCKETCHAT_APP_SECRET?.trim()
  if (!url && !secret) return undefined
  if (!url || !secret) throw new Error(`the rocketchat adapter needs ${url ? "FL0_ROCKETCHAT_APP_SECRET" : "FL0_ROCKETCHAT_APP_URL"} set too, or neither, to use the fl0 App`)
  if (hasCredentials(url)) throw new Error(`the rocketchat adapter's app.url ${CREDENTIALS_IN_URL}`)

  return { url: url.replace(/\/+$/, ""), secret }
}

// Carries the status and errorType only: no request, headers or token, so it is safe to log.
export class RocketChatError extends Error {
  constructor(readonly status: number, readonly errorType: string | undefined, message: string) {
    super(message)
    this.name = "RocketChatError"
  }
}

export interface Message {
  _id: string
  rid: string
  msg?: string
  u: { _id: string; username?: string; name?: string }
  tmid?: string
  // Set on system messages, such as a user joining.
  t?: string
  editedAt?: unknown
  ts?: unknown
  _updatedAt?: unknown
  mentions?: { _id?: string; username?: string }[]
  // By emoji, such as ":+1:", the usernames that reacted with it.
  reactions?: Record<string, { usernames: string[] }>
  // UIKit blocks; the fl0 App carries a click's answer in one of these.
  blocks?: { blockId?: unknown }[]
}

// The part of a WebSocket the realtime API uses, so tests can hand in a fake.
export interface Socket {
  send(data: string): void
  close(): void
  onopen: (() => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onclose: (() => void) | null
  onerror: ((event: unknown) => void) | null
}

export interface RealtimeHandlers {
  // Logged in and subscribed: from now on every new message arrives.
  ready(): void
  message(message: Message): void
  // Called once, when the connection ends for any reason but close().
  closed(error: RocketChatError): void
}

const PAGE = 50

// A thin wrapper over the REST API, and the realtime API's message stream.
export class RocketChatClient {
  private readonly rooms = new Map<string, Promise<string>>()
  private readonly names = new Map<string, Promise<string>>()
  private self: Promise<{ _id: string; username: string }> | undefined

  constructor(
    private readonly config: RocketChatConfig,
    private readonly fetcher: typeof fetch = globalThis.fetch,
    private readonly socket: (url: string) => Socket = url => new WebSocket(url) as unknown as Socket,
  ) {}

  private async request<T>(method: string, path: string, options: { query?: Record<string, string>; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
    const url = new URL(`${this.config.url}/api/v1/${path}`)
    for (const [k, v] of Object.entries(options.query ?? {})) url.searchParams.set(k, v)
    let res: Response
    try {
      res = await this.fetcher(url, {
        method,
        headers: {
          "x-user-id": this.config.userId,
          "x-auth-token": this.config.token,
          ...(options.body ? { "content-type": "application/json" } : {}),
        },
        ...(options.body ? { body: JSON.stringify(options.body) } : {}),
        ...(options.signal && { signal: options.signal }),
      })
    } catch (error) {
      // An aborted node's request ends with the node's reason, not as a network fault.
      if (options.signal?.aborted) throw options.signal.reason
      // A network error's cause can hold the request, so only its message is kept.
      throw new RocketChatError(0, undefined, this.redact(`rocketchat ${method} /api/v1/${path} failed: ${(error as Error).message ?? error}`))
    }
    const text = await res.text()
    let json: { errorType?: string; error?: string; message?: unknown } & Record<string, unknown> = {}
    try {
      json = text ? JSON.parse(text) : {}
    } catch {}
    if (!res.ok || json.success === false) {
      const reason = json.error ?? (typeof json.message === "string" ? json.message : undefined)
      const detail = [json.errorType, reason].filter(Boolean).join(": ")
      throw new RocketChatError(res.status, json.errorType, this.redact(`rocketchat ${method} /api/v1/${path} returned ${res.status}${detail ? ` ${detail}` : ""}`))
    }
    return json as T
  }

  // The user id isn't a secret on its own, but with the token it is a login, so both are kept out.
  redact(text: string) {
    return text.split(this.config.token).join("[redacted]").split(this.config.userId).join("[user]")
  }

  get userId() {
    return this.config.userId
  }

  // The bot's own user, asked once; a failure is asked again next time.
  me(): Promise<{ _id: string; username: string }> {
    this.self ??= this.request<{ _id: string; username: string }>("GET", "me").then(({ _id, username }) => ({ _id, username }))
    this.self.catch(() => (this.self = undefined))
    return this.self
  }

  room(ref: string): Promise<string> {
    let id = this.rooms.get(ref)
    if (!id) {
      id = ref.startsWith("#")
        ? this.request<{ room: { _id: string } }>("GET", "rooms.info", { query: { roomName: ref.slice(1) } }).then(r => r.room._id)
        : Promise.resolve(ref)
      this.rooms.set(ref, id)
      id.catch(() => this.rooms.delete(ref))
    }
    return id
  }

  // Asks the server about the room, by #name or by id, so an id is checked too; room() takes an id on trust.
  async roomInfo(ref: string): Promise<{ _id: string }> {
    const query: Record<string, string> = ref.startsWith("#") ? { roomName: ref.slice(1) } : { roomId: ref }

    return (await this.request<{ room: { _id: string } }>("GET", "rooms.info", { query })).room
  }

  // `id` gives the message an id of the sender's choosing, so a retry can look for it first.
  async send(rid: string, msg: string, tmid?: string, opts: { id?: string; images?: { name: string; url: string }[]; signal?: AbortSignal } = {}): Promise<Message> {
    const attachments = opts.images?.map(({ name, url }) => ({ title: name, title_link: url, image_url: url }))
    const message = { ...(opts.id && { _id: opts.id }), rid, msg, ...(tmid && { tmid }), ...(attachments?.length && { attachments }) }
    return (await this.request<{ message: Message }>("POST", "chat.sendMessage", { body: { message }, signal: opts.signal })).message
  }

  // The message with this id, or undefined when the server has none.
  async findMessage(msgId: string, signal?: AbortSignal): Promise<Message | undefined> {
    const found = await this.request<{ message?: Message }>("GET", "chat.getMessage", { query: { msgId }, signal }).catch(error => {
      if (error instanceof RocketChatError && error.status === 400) return { message: undefined }
      throw error
    })
    return found.message ?? undefined
  }

  // The message, checked to be in the room, so an id from elsewhere fails clearly.
  async getMessage(rid: string, msgId: string): Promise<Message> {
    const missing = () => new Error(`message ${msgId} is not in room ${rid}`)
    const found = await this.request<{ message: Message }>("GET", "chat.getMessage", { query: { msgId } }).catch(error => {
      if (error instanceof RocketChatError && error.status === 400) throw missing()
      throw error
    })
    if (found.message?.rid !== rid) throw missing()
    return found.message
  }

  // shouldReact makes this add only: without it the server toggles, and a second call would take the reaction off.
  async react(msgId: string, emoji: string): Promise<void> {
    await this.request("POST", "chat.react", { body: { messageId: msgId, emoji, shouldReact: true } })
  }

  // Every reply in the thread under `tmid`, oldest first, a page at a time.
  async *threadMessages(tmid: string): AsyncGenerator<Message> {
    for (let offset = 0; ; offset += PAGE) {
      const page = await this.request<{ messages?: Message[]; total?: number }>("GET", "chat.getThreadMessages", {
        query: { tmid, count: String(PAGE), offset: String(offset), sort: JSON.stringify({ ts: 1 }) },
      })
      const messages = page.messages ?? []
      yield* messages
      if (messages.length < PAGE || (page.total !== undefined && offset + PAGE >= page.total)) return
    }
  }

  // A user's full name, or their username when they have none or the server won't say.
  userName(id: string, fallback = id): Promise<string> {
    let name = this.names.get(id)
    if (!name) {
      name = this.request<{ user?: { name?: unknown; username?: unknown } }>("GET", "users.info", { query: { userId: id } }).then(
        ({ user }) => (typeof user?.name === "string" && user.name.trim() ? user.name : typeof user?.username === "string" ? user.username : fallback),
        error => {
          // Only a missing user is remembered; a server error is asked again next time.
          if (!(error instanceof RocketChatError && error.status === 400)) this.names.delete(id)
          return fallback
        },
      )
      this.names.set(id, name)
    }
    return name
  }

  // Opens the realtime API over DDP and streams new messages in every room the bot is in; returns how to close it.
  realtime(on: RealtimeHandlers): () => void {
    const url = `${this.config.url.replace(/^http/, "ws")}/websocket`
    const ws = this.socket(url)
    let done = false
    const end = (message: string) => {
      if (done) return
      done = true
      try {
        ws.close()
      } catch {}
      on.closed(new RocketChatError(0, undefined, this.redact(message)))
    }
    const send = (frame: Record<string, unknown>) => {
      try {
        ws.send(JSON.stringify(frame))
      } catch (error) {
        end(`rocketchat realtime send failed: ${(error as Error).message ?? error}`)
      }
    }
    ws.onopen = () => send({ msg: "connect", version: "1", support: ["1"] })
    ws.onmessage = event => {
      let frame: { msg?: string; id?: string; error?: { error?: unknown; reason?: unknown }; subs?: string[]; collection?: string; fields?: { args?: unknown[] } }
      try {
        frame = JSON.parse(String(event.data))
      } catch {
        return
      }
      if (frame.msg === "ping") return send({ msg: "pong" })
      if (frame.msg === "connected") return send({ msg: "method", method: "login", id: "login", params: [{ resume: this.config.token }] })
      if (frame.msg === "result" && frame.id === "login") {
        if (frame.error) return end(`rocketchat realtime login failed: ${frame.error.error ?? ""} ${frame.error.reason ?? ""}`.trim())
        return send({ msg: "sub", id: "messages", name: "stream-room-messages", params: ["__my_messages__", false] })
      }
      if (frame.msg === "nosub" && frame.id === "messages") return end(`rocketchat realtime subscription refused: ${frame.error?.reason ?? "no reason given"}`)
      if (frame.msg === "ready" && frame.subs?.includes("messages")) return on.ready()
      if (frame.msg === "changed" && frame.collection === "stream-room-messages") {
        const message = frame.fields?.args?.[0] as Message | undefined
        if (message && typeof message._id === "string" && typeof message.rid === "string") on.message(message)
      }
    }
    // An error event is always followed by close, so close alone reports it.
    ws.onerror = () => {}
    ws.onclose = () => end("rocketchat realtime connection closed")
    return () => {
      done = true
      ws.close()
    }
  }
}

// Calls the fl0 Rocket.Chat App's endpoints with the shared secret, which never appears in an error.
export class RocketChatAppClient {
  constructor(
    private readonly config: RocketChatAppConfig,
    private readonly fetcher: typeof fetch = globalThis.fetch,
  ) {}

  private async post<T>(path: string, body: unknown): Promise<T> {
    let res: Response
    try {
      res = await this.fetcher(`${this.config.url}/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-fl0-secret": this.config.secret },
        body: JSON.stringify(body),
      })
    } catch (error) {
      throw new RocketChatError(0, undefined, this.redact(`rocketchat App /${path} failed: ${(error as Error).message ?? error}`))
    }
    const text = await res.text()
    let json: { error?: unknown } & Record<string, unknown> = {}
    try {
      json = text ? JSON.parse(text) : {}
    } catch {}
    if (!res.ok) {
      const reason = typeof json.error === "string" ? ` ${json.error}` : ""
      throw new RocketChatError(res.status, undefined, this.redact(`rocketchat App /${path} returned ${res.status}${reason}`))
    }
    return json as T
  }

  private redact(text: string) {
    return text.split(this.config.secret).join("[redacted]")
  }

  async ask(body: { room: string; question: string; options: unknown }): Promise<{ roomId: string; msgId: string }> {
    const { roomId, msgId } = await this.post<{ roomId?: unknown; msgId?: unknown }>("ask", body)
    if (typeof roomId !== "string" || typeof msgId !== "string") throw new RocketChatError(200, undefined, "rocketchat App /ask returned no roomId and msgId")
    return { roomId, msgId }
  }

  async close(body: { roomId: string; msgId: string; note?: string }): Promise<void> {
    await this.post("close", body)
  }
}
