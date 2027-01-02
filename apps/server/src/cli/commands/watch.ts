import { existsSync } from "node:fs"
import { resolve } from "node:path"
import { FlowVersions, TriggerSeen, WatcherLines, openDb, recentEnds } from "@fl0/db"
import { adapterErrors, adapters, fl0 } from "../../adapters.ts"
import { namedFlows } from "../../flows.ts"
import { config } from "../../config/load.ts"
import { makeEngine } from "../../engine.ts"
import { checkFailures } from "../../failure-pause.ts"
import { FlowSwitch } from "../../flow-switch.ts"
import { maskSecrets } from "../../mask.ts"
import { dbOptions, dbPath, flowsDir, release, repoRoot, workRepo } from "../../paths.ts"
import { currentPinning, needsRelease } from "../../pinning.ts"
import { printEvent } from "../../run-printer.ts"
import { limitOn } from "../../usage-limits.ts"
import { stopSignal } from "../../signals.ts"
import { flowLoader, processWaits } from "../../waiting.ts"
import { Watcher, engineRuns, startWatching, stopWatching } from "../../watch.ts"
import { recordWatcher } from "../../watch-pid.ts"
import { exits, type CliCommand } from "../command.ts"
import { cwd, folder, library } from "../context.ts"

// fl0 watch [flows/*.json]: starts a run each time an adapter trigger fires or a cron trigger ticks, until SIGINT, SIGTERM or SIGHUP.
// Each Flow file is read again when it changes, so a save or a pull is live without a restart.
async function watch(files: string[]): Promise<number> {
  const named = files.map(f => resolve(cwd, f))
  for (const file of named) if (!existsSync(file)) console.log(`✗ ${file} does not exist; it is watched once it does`)
  const source = named.length ? namedFlows(folder, named) : folder

  console.log(`Claude settings: ${config.claudeConfigDir()}`)
  const { engine, log, telemetry, driveChildren } = makeEngine(library)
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
  const waits = processWaits("watch", openDb(dbPath, dbOptions), { engine, log, load: flowLoader(versions, folder), follow })
  driveChildren(waits)
  // A Run that a Flow retries is driven on here, as the watcher outlives the Run that asked.
  fl0.retryWith({ waits, load: flowLoader(versions, folder) })
  // What each trigger has fired for is kept in this folder's database, so what arrived while nothing watched fires now.
  const seenDb = openDb(dbPath, dbOptions)
  // A cancelRunning trigger stops a run the way fl0 stop does, so it ends on its error port and is recorded stopped.
  // Its lines are kept for the canvas's Logs page as well as printed.
  const watcherLines = new WatcherLines(seenDb)
  // Read before each trigger starts a Run, so fl0 flows off takes effect without a restart (ADR 0023).
  const switches = new FlowSwitch(seenDb, config.flowsOff)
  fl0.switchWith(switches)
  const secrets = config.secretValues()
  const watcher = new Watcher({
    source, adapters,
    refuse: flow => (needsRelease(flow, currentPinning()) ? `${flow.id} works on this checkout's own repo, so it is watched only from a pinned release` : undefined),
    // Each version watched is history from when it is taken on, whether or not a run ever starts on it (ADR 0018).
    seen: flow => void versions.see(flow, { source: "file" }),
    start: engineRuns(engine, waits, versions, follow, { log, limits: config.limits }), memory: scope => new TriggerSeen(seenDb, scope),
    stop: (runId, reason) => waits.stop(runId, reason), record: line => watcherLines.append(line),
    mask: text => maskSecrets(text, secrets),
    enabled: flowId => switches.enabled(flowId),
    // Read from the log, so a limit met by any process on this folder holds the triggers here.
    limited: flow => limitOn(flow, log.usageLimits(), id => {
      const entry = folder.read(id)

      return entry?.ok ? entry.flow : undefined
    }),
    // A Flow failing every Run is switched off after its limit of failures in a row, with the Runs named (ADR 0034).
    afterRunEnd: flow => void checkFailures({
      flowId: flow.id, policy: flow.policy.pauseAfterFailures, fallback: config.flowsPauseAfterFailures, switches,
      ends: (flowId, query) => recentEnds(seenDb, flowId, query),
      note: (message, runIds) => {
        console.log(message)
        watcherLines.append({ at: Date.now(), level: "warn", kind: "switched-off", flowId: flow.id, runId: runIds[0], message, reason: `failures:${runIds.join(",")}` })
      },
    }),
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
  // A save can add a trigger, or a named file appear, so it goes on watching with none yet.
  if (count === 0) console.log(`watching ${named.length ? named.join(", ") : flowsDir} for Flows; none has a trigger yet`)

  console.log(release ? `fl0 ${release} (pinned) watching for ${workRepo}` : `fl0 from ${repoRoot} watching for ${workRepo}`)
  const forgetWatcher = recordWatcher(workRepo)
  note("start", `fl0 watch started: ${count} trigger${count === 1 ? "" : "s"} in ${watcher.watched().length} Flow${watcher.watched().length === 1 ? "" : "s"}`)
  await stopSignal()
  const running = watcher.running()
  console.log(running.length ? `stopping; waiting for ${running.map(r => `${r.runId} (${r.subject})`).join(", ")}` : "stopping")
  await stopWatching(watcher, waits)
  forgetWatcher()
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
    .argument("[files...]", "Flow files; every Flow in the folder when none is named, including ones added later")
    .action(exits(watch)),
}
