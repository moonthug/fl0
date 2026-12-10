import { Hono } from "hono"
import { createNodeWebSocket, type NodeWebSocket } from "@hono/node-ws"
import type { FlowVersions, SqliteEventLog } from "@fl0/db"
import type { Engine, SkillInfo, Stamped } from "@fl0/engine"
import type { OutputCatalog } from "@fl0/graph"
import type { FlowFolder } from "./flows.ts"
import { currentPinning, needsRelease, type Pinning } from "./pinning.ts"

// skills is read on each request, so a skill added to the repo shows up without a restart.
export type AppDeps = {
  flows: FlowFolder
  versions: FlowVersions
  skills: () => SkillInfo[]
  catalog?: OutputCatalog
  // The engine and the log it writes to; without them the server only edits flows.
  // pinning says where fl0 runs from, for the ADR 0001 check; tests pass their own.
  runs?: { engine: Engine; log: SqliteEventLog; pinning?: () => Pinning }
}

// The HTTP API without a listener, so tests drive it with app.request against a temporary flows folder.
export function createApp({ flows, versions, skills, catalog = {}, runs }: AppDeps): Hono {
  const app = new Hono()

  app.get("/api/health", c => c.json({ ok: true }))

  app.get("/api/skills", c => c.json(skills()))

  app.get("/api/catalog", c => c.json(catalog))

  app.get("/api/flows", async c => {
    const entries = await flows.list()

    return c.json(entries.map(e => ({ id: e.id, ok: e.ok, name: e.ok ? e.flow.name : e.id })))
  })

  app.get("/api/flows/:id", async c => {
    const entry = await flows.get(c.req.param("id"))

    return entry ? c.json(entry) : c.json({ error: "not found" }, 404)
  })

  app.put("/api/flows/:id", async c => {
    const id = c.req.param("id")
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ ok: false, error: "the body is not JSON" }, 400)
    }

    const result = await flows.save(id, body)
    if (result.ok) {
      versions.record(result.flow)

      return c.json({ id, ok: true, flow: result.flow })
    }
    if (result.reason === "not found") return c.json({ ok: false, error: `no flow "${id}"` }, 404)
    if (result.reason === "invalid") return c.json({ ok: false, error: "not a valid flow", issues: result.issues }, 422)

    return c.json({ ok: false, error: `flow "${id}" was saved as version ${result.version} since this draft was loaded`, version: result.version }, 409)
  })

  if (runs) {
    const { engine, log, pinning = currentPinning } = runs

    app.post("/api/flows/:id/runs", async c => {
      const id = c.req.param("id")
      const entry = await flows.get(id)
      if (!entry) return c.json({ error: `no flow "${id}"` }, 404)
      if (!entry.ok) return c.json({ error: "not a valid flow", issues: entry.issues }, 422)
      if (needsRelease(entry.flow, pinning())) {
        const error = `${id} works on this checkout's own repo, so run it from a pinned release (pnpm fl0 release <tag>), or set FL0_UNPINNED=1`

        return c.json({ error }, 409)
      }

      const text = await c.req.text()
      let trigger: unknown = {}
      try {
        if (text.trim()) trigger = JSON.parse(text)
      } catch {
        return c.json({ error: "the body is not JSON" }, 400)
      }

      const runId = engine.start(entry.flow, trigger)
      // The run outlives the request; its progress is read from the log.
      engine.run(runId).catch(err => {
        console.error(`run ${runId} failed:`, err)
        // Finish it in the log, so it isn't listed as running and its sockets close.
        if (!log.read(runId).some(e => e.kind === "run.finished")) {
          log.append({ kind: "run.finished", runId, status: "failed", reason: (err as Error).message })
        }
      })

      return c.json({ runId }, 202)
    })

    app.get("/api/runs", c => c.json(log.runs()))

    app.get("/api/runs/:id", c => {
      const id = c.req.param("id")
      const summary = log.runs().find(r => r.id === id)

      return summary ? c.json({ ...summary, events: log.read(id) }) : c.json({ error: "not found" }, 404)
    })
  }

  return app
}

// The app plus /ws/runs/:id, which replays a run's events, streams new ones and closes after run.finished.
export function createServer(deps: AppDeps): { app: Hono; injectWebSocket: NodeWebSocket["injectWebSocket"] } {
  const app = createApp(deps)
  const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app })
  const log = deps.runs?.log

  app.get("/ws/runs/:id", upgradeWebSocket(c => {
    const runId = c.req.param("id")!
    let unsubscribe = () => {}

    return {
      onOpen: (_event, ws) => {
        if (!log) return ws.close(1011, "no engine")

        const send = (e: Stamped) => {
          ws.send(JSON.stringify(e))
          if (e.kind === "run.finished") {
            unsubscribe()
            ws.close(1000, "run finished")
          }
        }
        // Read and subscribe in one tick, so no event falls between them.
        const past = log.read(runId)
        if (!past.length) return ws.close(4404, "no such run")
        if (!past.some(e => e.kind === "run.finished")) unsubscribe = log.subscribe(runId, send)
        past.forEach(send)
      },
      onClose: () => unsubscribe(),
    }
  }))

  return { app, injectWebSocket }
}
