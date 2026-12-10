// An in-memory homeserver behind a fetch-compatible handler, so the matrix adapter runs without a network.
export interface FakeCall {
  method: string
  path: string
  query: Record<string, string>
  body?: unknown
  authorization: string | null
}

interface TimelineEvent {
  room: string
  event_id: string
  type: string
  sender: string
  content: Record<string, unknown>
  batch: number
}

export const FAKE_TOKEN = "syt_fake_secret_token"

export function fakeHomeserver() {
  const bot = "@fl0:fake.server"
  const rooms = { plain: "!plain:fake.server", other: "!other:fake.server", encrypted: "!secret:fake.server" }
  const aliases: Record<string, string> = { "#fl0:fake.server": rooms.plain }
  const encrypted = new Set([rooms.encrypted])
  const displayNames = new Map<string, string>()
  const timeline: TimelineEvent[] = []
  const calls: FakeCall[] = []
  let batch = 0
  let eventSeq = 0
  // Set to make every request answer with this status, as a broken or unauthorised server would.
  let failWith: number | undefined
  const state = { timelineLimit: 50 }

  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

  const append = (room: string, sender: string, type: string, content: Record<string, unknown>) => {
    const event_id = `$e${++eventSeq}`
    timeline.push({ room, event_id, type, sender, content, batch: ++batch })
    return event_id
  }

  const handler = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)
    const path = decodeURIComponent(url.pathname.replace(/^\/_matrix\/client\/v[13]/, ""))
    const method = (init.method ?? "GET").toUpperCase()
    const authorization = new Headers(init.headers).get("authorization")
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ method, path, query: Object.fromEntries(url.searchParams), body, authorization })

    if (failWith) return json(failWith, { errcode: "M_UNKNOWN_TOKEN", error: `Invalid token ${FAKE_TOKEN}` })
    if (authorization !== `Bearer ${FAKE_TOKEN}`) return json(401, { errcode: "M_UNKNOWN_TOKEN", error: "Unrecognised access token" })

    if (path === "/account/whoami") return json(200, { user_id: bot })

    const p = path.match(/^\/profile\/([^/]+)\/displayname$/)
    if (p && method === "GET") {
      const name = displayNames.get(p[1]!)
      return name ? json(200, { displayname: name }) : json(404, { errcode: "M_NOT_FOUND", error: "Profile not found" })
    }

    let m = path.match(/^\/directory\/room\/(.+)$/)
    if (m) {
      const roomId = aliases[m[1]!]
      return roomId ? json(200, { room_id: roomId, servers: ["fake.server"] }) : json(404, { errcode: "M_NOT_FOUND", error: "Room alias not found" })
    }

    m = path.match(/^\/rooms\/([^/]+)\/state\/m\.room\.encryption\/?$/)
    if (m) {
      return encrypted.has(m[1]!)
        ? json(200, { algorithm: "m.megolm.v1.aes-sha2" })
        : json(404, { errcode: "M_NOT_FOUND", error: "Event not found" })
    }

    m = path.match(/^\/rooms\/([^/]+)\/event\/([^/]+)$/)
    if (m && method === "GET") {
      const found = timeline.find(e => e.room === m![1] && e.event_id === m![2])
      if (!found) return json(404, { errcode: "M_NOT_FOUND", error: "Event not found" })
      const { batch: _, ...event } = found
      return json(200, { ...event, room_id: event.room, origin_server_ts: 0 })
    }

    // Oldest first, as dir=f asks; one page, since tests keep threads short.
    m = path.match(/^\/rooms\/([^/]+)\/relations\/([^/]+)\/m\.thread$/)
    if (m && method === "GET") {
      const chunk = timeline
        .filter(e => e.room === m![1] && (e.content["m.relates_to"] as { rel_type?: string; event_id?: string } | undefined)?.event_id === m![2])
        .filter(e => (e.content["m.relates_to"] as { rel_type?: string }).rel_type === "m.thread")
        .map(({ batch: _, room, ...event }) => ({ ...event, room_id: room, origin_server_ts: 0 }))
      return json(200, { chunk: url.searchParams.get("dir") === "f" ? chunk : chunk.reverse() })
    }

    m = path.match(/^\/rooms\/([^/]+)\/send\/([^/]+)\/([^/]+)$/)
    if (m && method === "PUT") return json(200, { event_id: append(m[1]!, bot, m[2]!, body) })

    if (path === "/sync") {
      const since = Number(url.searchParams.get("since") ?? 0)
      const fresh = url.searchParams.has("since") ? timeline.filter(e => e.batch > since) : timeline
      const join: Record<string, { timeline: { events: unknown[]; limited: boolean } }> = {}
      for (const { room, batch: _, ...event } of fresh) {
        if (event.type !== "m.room.message") continue
        ;(join[room] ??= { timeline: { events: [], limited: false } }).timeline.events.push({ ...event, origin_server_ts: 0 })
      }
      // A real server returns only the newest events of a busy room, and marks the timeline limited.
      for (const { timeline } of Object.values(join)) {
        if (timeline.events.length <= state.timelineLimit) continue
        timeline.events = timeline.events.slice(-state.timelineLimit)
        timeline.limited = true
      }
      return json(200, { next_batch: String(batch), rooms: { join } })
    }

    return json(404, { errcode: "M_UNRECOGNIZED", error: `no route ${method} ${path}` })
  }

  return {
    // How many events one sync returns per room before it marks the timeline limited.
    get timelineLimit() {
      return state.timelineLimit
    },
    set timelineLimit(n: number) {
      state.timelineLimit = n
    },
    fetch: handler as typeof fetch,
    homeserver: "https://fake.server",
    token: FAKE_TOKEN,
    bot,
    rooms,
    calls,
    timeline,
    // A message from someone in a room, as a Matrix client would send it.
    postAs: (sender: string, content: Record<string, unknown>, room = rooms.plain) =>
      append(room, sender, "m.room.message", { msgtype: "m.text", ...content }),
    // A reply in the thread under `rootId`, as Element sends it.
    replyInThread: (sender: string, rootId: string, body: string, room = rooms.plain) =>
      append(room, sender, "m.room.message", {
        msgtype: "m.text",
        body,
        "m.relates_to": { rel_type: "m.thread", event_id: rootId, is_falling_back: true, "m.in_reply_to": { event_id: rootId } },
      }),
    setDisplayName: (userId: string, name: string) => void displayNames.set(userId, name),
    fail: (status: number | undefined) => void (failWith = status),
  }
}
