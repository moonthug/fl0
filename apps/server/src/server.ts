import { serve } from "@hono/node-server"
import { createNodeWebSocket } from "@hono/node-ws"
import { Hono } from "hono"
import { MemoryEventLog, SkillLibrary } from "@fl0/engine"
import { FlowFolder } from "./flows.ts"
import { flowsDir, libraryDir, repoRoot } from "./paths.ts"

const PORT = Number(process.env.FL0_PORT ?? 4317)

const library = new SkillLibrary(libraryDir)
const flows = new FlowFolder(flowsDir, () => library.names(repoRoot))
const eventLog = new MemoryEventLog()

const app = new Hono()
const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app })

app.get("/api/health", c => c.json({ ok: true }))

app.get("/api/flows", async c => {
  const entries = await flows.list()

  return c.json(entries.map(e => ({ id: e.id, ok: e.ok, name: e.ok ? e.flow.name : e.id })))
})

app.get("/api/flows/:id", async c => {
  const entry = await flows.get(c.req.param("id"))

  return entry ? c.json(entry) : c.json({ error: "not found" }, 404)
})

app.get("/ws/runs/:id", upgradeWebSocket(c => {
  const runId = c.req.param("id")!
  let unsubscribe = () => {}

  return {
    onOpen: (_event, ws) => {
      for (const e of eventLog.read(runId)) ws.send(JSON.stringify(e))
      unsubscribe = eventLog.subscribe(runId, e => ws.send(JSON.stringify(e)))
    },
    onClose: () => unsubscribe(),
  }
}))

const server = serve({ fetch: app.fetch, port: PORT }, info => {
  console.log(`fl0 server on http://localhost:${info.port}`)
})
injectWebSocket(server)
