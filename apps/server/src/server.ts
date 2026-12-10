import { serve } from "@hono/node-server"
import { FlowVersions, openDb } from "@fl0/db"
import { SkillLibrary } from "@fl0/engine"
import { adapters } from "./adapters.ts"
import { createServer } from "./app.ts"
import { outputCatalog } from "./catalog.ts"
import { makeEngine } from "./engine.ts"
import { FlowFolder } from "./flows.ts"
import { dbPath, flowsDir, libraryDir, workRepo } from "./paths.ts"

const PORT = Number(process.env.FL0_PORT ?? 4317)

const library = new SkillLibrary(libraryDir)
// The same skills and adapters as `pnpm fl0 validate`, so the server accepts exactly what the CLI does.
const flows = new FlowFolder(flowsDir, () => library.names(workRepo), adapters)
const versions = new FlowVersions(openDb(dbPath))
// The same engine and SQLite event log as `fl0 run`, so runs from either show up in both.
const runs = makeEngine(library)

const { app, injectWebSocket } = createServer({ flows, versions, skills: () => library.list(workRepo), catalog: outputCatalog(adapters), runs })

const server = serve({ fetch: app.fetch, port: PORT }, info => {
  console.log(`fl0 server on http://localhost:${info.port}`)
})
injectWebSocket(server)
