// First, so the folder's fl0.yaml and .fl0/.env are in process.env before paths.ts and the adapters read it.
import { config } from "./config/load.ts"
import { homedir } from "node:os"
import { serve } from "@hono/node-server"
import { DbOwnedElsewhere, FlowVersions, WatcherLines, openDb } from "@fl0/db"
import { SkillLibrary, channelRegistry } from "@fl0/engine"
import { adapters, fl0, github } from "./adapters.ts"
import { createServer } from "./app.ts"
import { prStateFrom } from "./scorecard.ts"
import { outputCatalog } from "./catalog.ts"
import { makeEngine } from "./engine.ts"
import { FlowFolder } from "./flows.ts"
import { FlowSwitch } from "./flow-switch.ts"
import { STOP_SIGNALS } from "./signals.ts"
import { claudeSuggest } from "./suggest.ts"
import { claudeFlowSuggest } from "./suggest-flow.ts"
import { flowLoader, processWaits } from "./waiting.ts"
import { dbOptions, dbPath, flowsDir, libraryDir, release, repoRoot, workRepo } from "./paths.ts"
import { GitHubReleases } from "./releases.ts"
import { VersionCheck } from "./version-check.ts"

const PORT = Number(process.env.FL0_PORT ?? 4317)
// Unset, it listens on every interface, as before.
const HOST = process.env.FL0_HOST || undefined

const library = new SkillLibrary(libraryDir)
// The same skills and adapters as `pnpm fl0 validate`, so the server accepts exactly what the CLI does.
const flows = new FlowFolder(flowsDir, () => library.names(workRepo), adapters, outputCatalog(adapters))
// A database another folder's fl0 owns ends the server with that one line, which is what `fl0 up` then shows.
function openOwn() {
  try {
    return openDb(dbPath, dbOptions)
  } catch (err) {
    if (!(err instanceof DbOwnedElsewhere)) throw err

    console.error(err.message)
    process.exit(1)
  }
}

const versions = new FlowVersions(openOwn())
// The same engine and SQLite event log as `fl0 run`, so runs from either show up in both.
const runs = makeEngine(library)
// Runs left waiting on a person that no live fl0 watch holds get their timers back, or time out if they're already due;
// runs left running by a fl0 that is gone go on from their event logs, the node they were in running again.
const db = openOwn()
const waits = processWaits("serve", db, { ...runs, load: flowLoader(versions, flows) })
runs.driveChildren(waits)
// Before any Run goes on, so a Flow's fl0 retryRun op finds this process ready to drive the Run it retries.
fl0.retryWith({ waits, load: flowLoader(versions, flows) })
const switches = new FlowSwitch(db, config.flowsOff)
fl0.switchWith(switches)
await waits.resume()
// And so do runs `fl0 run` leaves waiting, or whose watcher stops, while the server is up.
waits.start()

const { app, injectWebSocket } = createServer({ dir: workRepo, home: homedir(), flows, versions, skills: () => library.list(workRepo), catalog: outputCatalog(adapters), channels: channelRegistry(adapters), runs: { ...runs, waits, db, limits: config.limits, agents: config.agents }, switches, suggest: claudeSuggest(), suggestFlow: { claude: claudeFlowSuggest(), adapters }, secrets: () => config.secretValues(), prState: prStateFrom(github.ops.readPullRequest), adapters, version: new VersionCheck(release, () => GitHubReleases.forInstall(repoRoot)) })

// Its starting and stopping show on the Logs page beside the watcher's lines.
const serveLines = new WatcherLines(db)
const server = serve({ fetch: app.fetch, port: PORT, hostname: HOST }, info => {
  console.log(`fl0 server on http://localhost:${info.port}`)
  serveLines.append({ at: Date.now(), level: "info", kind: "start", message: `fl0 serve started on port ${info.port}` })
})
injectWebSocket(server)

// On any stop signal its runs are let go, unfinished, for the next fl0 serve, or a live fl0 watch, to resume; their leases are given back, and traced runs' last spans sent.
let stopping = false
for (const signal of STOP_SIGNALS) {
  process.on(signal, () => {
    if (stopping) return
    stopping = true
    void (async () => {
      serveLines.append({ at: Date.now(), level: "info", kind: "stop", message: "fl0 serve stopped" })
      await waits.close("fl0 serve stopped")
      server.close()
      await runs.telemetry?.shutdown()
    })().finally(() => process.exit(0))
  })
}
