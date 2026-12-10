import { randomUUID } from "node:crypto"
import { z } from "zod"

// Room version 12 ids carry no server part (!opaque), older ones do (!abc:server); an alias always names its server.
export const RoomRef = z.string().regex(/^(![^\s:]+(:\S+)?|#[^\s:]+:\S+)$/, "a room id (!abc or !abc:server) or alias (#name:server)")

export interface MatrixConfig {
  homeserver: string
  token: string
}

// Read on connect, never at import, so validate and tests run without the env vars.
export function resolveMatrixConfig(env: Record<string, string | undefined> = process.env): MatrixConfig {
  const homeserver = env.FL0_MATRIX_HOMESERVER?.trim()
  const token = env.FL0_MATRIX_TOKEN?.trim()
  const missing = [!homeserver && "FL0_MATRIX_HOMESERVER", !token && "FL0_MATRIX_TOKEN"].filter(Boolean)
  if (missing.length) throw new Error(`the matrix adapter needs ${missing.join(" and ")} set in the environment`)
  return { homeserver: homeserver!.replace(/\/+$/, ""), token: token! }
}

// Carries the status and errcode only: no request, headers or token, so it is safe to log.
export class MatrixError extends Error {
  constructor(readonly status: number, readonly errcode: string | undefined, message: string) {
    super(message)
    this.name = "MatrixError"
  }
}

export interface SyncEvent {
  event_id: string
  type: string
  sender: string
  content: Record<string, unknown>
}

export interface SyncResponse {
  next_batch: string
  rooms?: { join?: Record<string, { timeline?: { events?: SyncEvent[]; limited?: boolean } }> }
}

// Only room messages in joined rooms, so a busy account's sync stays small.
const SYNC_FILTER = JSON.stringify({
  presence: { types: [] },
  account_data: { types: [] },
  room: {
    timeline: { types: ["m.room.message"], limit: 50 },
    state: { types: [] },
    ephemeral: { types: [] },
    account_data: { types: [] },
  },
})

// A thin wrapper over the client-server v3 API.
export class MatrixClient {
  private readonly rooms = new Map<string, Promise<string>>()
  private readonly checked = new Map<string, Promise<void>>()
  private readonly names = new Map<string, Promise<string>>()
  private me: Promise<string> | undefined

  constructor(private readonly config: MatrixConfig, private readonly fetcher: typeof fetch = globalThis.fetch) {}

  private async request<T>(method: string, path: string, options: { query?: Record<string, string>; body?: unknown; version?: string } = {}): Promise<T> {
    const url = new URL(`${this.config.homeserver}/_matrix/client/${options.version ?? "v3"}${path}`)
    for (const [k, v] of Object.entries(options.query ?? {})) url.searchParams.set(k, v)
    let res: Response
    try {
      res = await this.fetcher(url, {
        method,
        headers: { authorization: `Bearer ${this.config.token}`, ...(options.body ? { "content-type": "application/json" } : {}) },
        ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      })
    } catch (error) {
      // A network error's cause can hold the request, so only its message is kept.
      throw new MatrixError(0, undefined, this.redact(`matrix ${method} ${path} failed: ${(error as Error).message ?? error}`))
    }
    const text = await res.text()
    let json: { errcode?: string; error?: string } & Record<string, unknown> = {}
    try {
      json = text ? JSON.parse(text) : {}
    } catch {}
    if (!res.ok) {
      const detail = [json.errcode, json.error].filter(Boolean).join(": ")
      throw new MatrixError(res.status, json.errcode, this.redact(`matrix ${method} ${path} returned ${res.status}${detail ? ` ${detail}` : ""}`))
    }
    return json as T
  }

  private redact(text: string) {
    return text.split(this.config.token).join("[redacted]")
  }

  whoami(): Promise<string> {
    this.me ??= this.request<{ user_id: string }>("GET", "/account/whoami").then(r => r.user_id)
    this.me.catch(() => (this.me = undefined))
    return this.me
  }

  // A profile without a display name, or one the server won't give, names the user by their id.
  displayName(userId: string): Promise<string> {
    let name = this.names.get(userId)
    if (!name) {
      name = this.request<{ displayname?: unknown }>("GET", `/profile/${encodeURIComponent(userId)}/displayname`).then(
        r => (typeof r.displayname === "string" && r.displayname.trim() ? r.displayname : userId),
        error => {
          // Only a missing profile is remembered; a server error is asked again next time.
          if (!(error instanceof MatrixError && error.status === 404)) this.names.delete(userId)
          return userId
        },
      )
      this.names.set(userId, name)
    }
    return name
  }

  resolveRoom(room: string): Promise<string> {
    let id = this.rooms.get(room)
    if (!id) {
      id = room.startsWith("#")
        ? this.request<{ room_id: string }>("GET", `/directory/room/${encodeURIComponent(room)}`).then(r => r.room_id)
        : Promise.resolve(room)
      this.rooms.set(room, id)
      id.catch(() => this.rooms.delete(room))
    }
    return id
  }

  assertUnencrypted(roomId: string): Promise<void> {
    let check = this.checked.get(roomId)
    if (!check) {
      check = this.request("GET", `/rooms/${encodeURIComponent(roomId)}/state/m.room.encryption/`).then(
        () => {
          throw new Error(`room ${roomId} is end-to-end encrypted; the matrix adapter only supports unencrypted rooms`)
        },
        error => {
          if (!(error instanceof MatrixError && error.status === 404)) throw error
        },
      )
      this.checked.set(roomId, check)
      // A refusal is remembered; a server error is tried again next time.
      check.catch(error => error instanceof MatrixError && this.checked.delete(roomId))
    }
    return check
  }

  // Resolves and checks a room before anything is sent to or read from it.
  async room(room: string): Promise<string> {
    const id = await this.resolveRoom(room)
    await this.assertUnencrypted(id)
    return id
  }

  async event(roomId: string, eventId: string): Promise<SyncEvent> {
    try {
      return await this.request<SyncEvent>("GET", `/rooms/${encodeURIComponent(roomId)}/event/${encodeURIComponent(eventId)}`)
    } catch (error) {
      if (error instanceof MatrixError && error.status === 404) throw new Error(`event ${eventId} is not in room ${roomId}`)
      throw error
    }
  }

  async send(roomId: string, type: string, content: Record<string, unknown>): Promise<string> {
    const path = `/rooms/${encodeURIComponent(roomId)}/send/${encodeURIComponent(type)}/${randomUUID()}`
    return (await this.request<{ event_id: string }>("PUT", path, { body: content })).event_id
  }

  // Every reply in the thread under `rootId`, oldest first; relations live under v1.
  async *threadReplies(roomId: string, rootId: string): AsyncGenerator<SyncEvent> {
    let from: string | undefined
    do {
      const page = await this.request<{ chunk?: SyncEvent[]; next_batch?: string }>(
        "GET",
        `/rooms/${encodeURIComponent(roomId)}/relations/${encodeURIComponent(rootId)}/m.thread`,
        { version: "v1", query: { dir: "f", limit: "50", ...(from ? { from } : {}) } },
      )
      yield* page.chunk ?? []
      from = page.next_batch
    } while (from)
  }

  sync(since: string | undefined, timeoutMs: number): Promise<SyncResponse> {
    return this.request<SyncResponse>("GET", "/sync", {
      query: { filter: SYNC_FILTER, timeout: String(timeoutMs), ...(since ? { since } : {}) },
    })
  }
}

// Keys are left out rather than undefined, so a Flow sees only the fields a message has; a thread reply has both.
export function relation(content: Record<string, unknown>): { threadRoot?: string; replyTo?: string } {
  const rel = content["m.relates_to"] as { rel_type?: unknown; event_id?: unknown; "m.in_reply_to"?: { event_id?: unknown } } | undefined
  const threadRoot = rel?.rel_type === "m.thread" && typeof rel.event_id === "string" ? rel.event_id : undefined
  const replyTo = rel?.["m.in_reply_to"]?.event_id
  return {
    ...(threadRoot && { threadRoot }),
    ...(typeof replyTo === "string" && replyTo && { replyTo }),
  }
}
