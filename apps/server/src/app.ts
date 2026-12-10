import { Hono } from "hono"
import type { FlowVersions } from "@fl0/db"
import type { SkillInfo } from "@fl0/engine"
import type { OutputCatalog } from "@fl0/graph"
import type { FlowFolder } from "./flows.ts"

// skills is read on each request, so a skill added to the repo shows up without a restart.
export type AppDeps = { flows: FlowFolder; versions: FlowVersions; skills: () => SkillInfo[]; catalog?: OutputCatalog }

// The HTTP API without a listener, so tests drive it with app.request against a temporary flows folder.
export function createApp({ flows, versions, skills, catalog = {} }: AppDeps): Hono {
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

  return app
}
