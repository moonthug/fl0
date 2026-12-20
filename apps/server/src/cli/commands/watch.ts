import { FlowVersions, TriggerSeen, WatcherLines, openDb } from "@fl0/db"
import { adapterErrors, adapters } from "../../adapters.ts"
import { config } from "../../config/load.ts"
import { makeEngine } from "../../engine.ts"
import { maskSecrets } from "../../mask.ts"
import { dbOptions, dbPath, release, repoRoot, workRepo } from "../../paths.ts"
import { currentPinning, needsRelease } from "../../pinning.ts"
import { printEvent } from "../../run-printer.ts"
import { stopSignal } from "../../signals.ts"
import { flowLoader, processWaits } from "../../waiting.ts"
import { Watcher, engineRuns, startWatching, stopWatching } from "../../watch.ts"
import { exits, type CliCommand } from "../command.ts"
import { flowEntries, folder, library } from "../context.ts"

// fl0 watch [flows/*.json]: starts a run each time an adapter trigger fires or a cron trigger ticks, until SIGINT, SIGTERM or SIGHUP.
async function watch(files: string[]): Promise<number> {
  const entries = await flowEntries(files)
  const flows = entries.flatMap(entry => {
    if (!entry.ok) {
      console.log(`✗ ${entry.id} is not valid, so it is not watched; see pnpm fl0 validate`)

      return []
    }
    if (needsRelease(entry.flow, currentPinning())) {
      console.log(`${entry.id} works on this checkout's own repo, so it is watched only from a pinned release`)

      return []
    }

    return [entry.flow]
  })

  console.log(`Claude settings: ${config.claudeConfigDir()}`)
  const { engine, log, telemetry } = makeEngine(library)
  // Each run is printed until it finishes: the ones it starts, and the ones it takes on, as after a restart.
  const follow = (runId: string) => {
    const unsubscribe = log.subscribe(runId, e => {
      printEvent(e)
      if (e.kind === "run.finished") unsubscribe()
    })
    for (const e of log.read(runId)) printEvent(e)
  }
  // Runs this watcher leaves waiting on a person stay its own while it runs, and are picked up again after a restart.
  const versions = new FlowVersions(openDb(dbPath, dbOptions))
  // Each graph watched is history from the start, whether or not a run ever starts on it (ADR 0018).
  for (const flow of flows) versions.see(flow, { source: "file" })
  const waits = processWaits("watch", openDb(dbPath, dbOptions), { engine, log, load: flowLoader(versions, folder), follow })
  // What each trigger has fired for is kept in this folder's database, so what arrived while nothing watched fires now.
  const seenDb = openDb(dbPath, dbOptions)
  // A cancelRunning trigger stops a run the way fl0 stop does, so it ends on its error port and is recorded stopped.
  // Its lines are kept for the canvas's Logs page as well as printed.
  const watcherLines = new WatcherLines(seenDb)
  const secrets = config.secretValues()
  const watcher = new Watcher({
    flows, adapters, start: engineRuns(engine, waits, versions, follow), memory: scope => new TriggerSeen(seenDb, scope),
    stop: (runId, reason) => waits.stop(runId, reason), record: line => watcherLines.append(line),
    mask: text => maskSecrets(text, secrets),
  })
  // A trigger that fails to poll is kept as a line too, not only printed.
  const stopHearing = adapterErrors.listen((adapter, source, error) => watcher.pollFailed(adapter, source, error))
  const note = (kind: "start" | "stop", message: string) => watcherLines.append({ at: Date.now(), level: "info", kind, message })

  let count: number
  try {
    count = await startWatching(watcher, waits)
  } catch (err) {
    console.log((err as Error).message)
    stopHearing()
    await stopWatching(watcher, waits)

    return 1
  }
  if (count === 0) {
    console.log("no adapter or cron triggers to watch")

    return 0
  }

  console.log(release ? `fl0 ${release} (pinned) watching for ${workRepo}` : `fl0 from ${repoRoot} watching for ${workRepo}`)
  note("start", `fl0 watch started: ${count} trigger${count === 1 ? "" : "s"} in ${flows.length} Flow${flows.length === 1 ? "" : "s"}`)
  await stopSignal()
  const running = watcher.running()
  console.log(running.length ? `stopping; waiting for ${running.map(r => `${r.runId} (${r.subject})`).join(", ")}` : "stopping")
  await stopWatching(watcher, waits)
  stopHearing()
  note("stop", "fl0 watch stopped")
  await telemetry?.shutdown()

  return 0
}

export const watchCommand: CliCommand = {
  name: "watch",
  similar: ["listen"],
  register: program => program.command("watch")
    .description("start Runs from adapter and cron triggers")
    .argument("[files...]", "Flow files; every Flow in the folder when none is named")
    .action(exits(watch)),
}
