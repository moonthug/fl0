import { serve } from "@hono/node-server"
import { FlowVersions, openDb } from "@fl0/db"
import { SkillLibrary } from "@fl0/engine"
import { adapters } from "./adapters.ts"
import { createServer } from "./app.ts"
import { outputCatalog } from "./catalog.ts"
import { makeEngine } from "./engine.ts"
import { FlowFolder } from "./flows.ts"
import { HumanWaits, flowLoader } from "./waiting.ts"
import { dbPath, flowsDir, libraryDir, workRepo } from "./paths.ts"

const PORT = Number(process.env.FL0_PORT ?? 4317)

const library = new SkillLibrary(libraryDir)
// The same skills and adapters as `pnpm fl0 validate`, so the server accepts exactly what the CLI does.
const flows = new FlowFolder(flowsDir, () => library.names(workRepo), adapters)
const versions = new FlowVersions(openDb(dbPath))
// The same engine and SQLite event log as `fl0 run`, so runs from either show up in both.
const runs = makeEngine(library)
// Runs left waiting on a person by an earlier server get their timers back, or time out if they're already due.
const waits = new HumanWaits({ ...runs, load: flowLoader(versions, flows) })
await waits.resume()
// And so do runs `fl0 run` or `fl0 watch` leave waiting while the server is up.
setInterval(() => void waits.resume().catch(err => console.error("resuming waiting runs failed:", err)), 60_000)

const { app, injectWebSocket } = createServer({ flows, versions, skills: () => library.list(workRepo), catalog: outputCatalog(adapters), runs: { ...runs, waits } })

const server = serve({ fetch: app.fetch, port: PORT }, info => {
  console.log(`fl0 server on http://localhost:${info.port}`)
})
injectWebSocket(server)

// Traced runs' last spans are batched, so send them before the server stops; untraced, the signals keep their default.
const { telemetry } = runs
if (telemetry) {
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void telemetry.shutdown().finally(() => process.exit(0)))
}
