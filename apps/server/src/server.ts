import { serve } from "@hono/node-server"
import { createNodeWebSocket } from "@hono/node-ws"
import { FlowVersions, openDb } from "@fl0/db"
import { MemoryEventLog, SkillLibrary } from "@fl0/engine"
import { adapters } from "./adapters.ts"
import { createApp } from "./app.ts"
import { outputCatalog } from "./catalog.ts"
import { FlowFolder } from "./flows.ts"
import { dbPath, flowsDir, libraryDir, workRepo } from "./paths.ts"

const PORT = Number(process.env.FL0_PORT ?? 4317)

const library = new SkillLibrary(libraryDir)
// The same skills and adapters as `pnpm fl0 validate`, so the server accepts exactly what the CLI does.
const flows = new FlowFolder(flowsDir, () => library.names(workRepo), adapters)
const versions = new FlowVersions(openDb(dbPath))
const eventLog = new MemoryEventLog()

const app = createApp({ flows, versions, skills: () => library.list(workRepo), catalog: outputCatalog(adapters) })
const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app })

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
