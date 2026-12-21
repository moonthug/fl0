import { FlowVersions, SqliteEventLog, openDb, versionSummary } from "@fl0/db"
import { diffFlows } from "@fl0/graph"
import { adapters } from "../../adapters.ts"
import { formatFlowDiff, resolveSide, type FormatOptions } from "../../flow-diff.ts"
import { formatHistory, historyOf } from "../../flow-history.ts"
import { config } from "../../config/load.ts"
import { osUser, restoreVersion } from "../../flow-restore.ts"
import { FlowSwitch } from "../../flow-switch.ts"
import { describeFlows } from "../../flows.ts"
import { importFromGit } from "../../git-history.ts"
import { dbOptions, dbPath } from "../../paths.ts"
import { exits, type CliCommand } from "../command.ts"
import { cwd, flowEntries, folder } from "../context.ts"

// fl0 flows [flows/*.json]: lists each flow with its triggers, and exits 0 even for invalid ones because listing isn't validating.
async function flows(files: string[]): Promise<number> {
  const entries = await flowEntries(files)

  const switches = new FlowSwitch(openDb(dbPath, dbOptions), config.flowsOff)

  for (const line of describeFlows(entries, adapters, id => switches.enabled(id))) console.log(line)

  return 0
}

// fl0 flows on|off <id>: switches the Flow's triggers in this fl0's database, so no file changes and nothing needs review (ADR 0023).
async function switchFlow(id: string, enabled: boolean): Promise<number> {
  if (!(await folder.get(id))) {
    console.log(`no Flow ${id} in the folder`)

    return 1
  }
  const state = new FlowSwitch(openDb(dbPath, dbOptions), config.flowsOff).set(id, enabled, osUser() ?? "cli")
  console.log(`${id} is ${enabled ? "on" : "off"} (by ${state.by}, at ${state.at})`)

  return 0
}

// fl0 flows diff <id> <a> [b]: exits 0 whether or not they differ, as a difference is an answer, not a failure.
async function diff(id: string, a: string, b: string | undefined, opts: FormatOptions & { json?: boolean }): Promise<number> {
  const deps = { versions: new FlowVersions(openDb(dbPath, dbOptions)), folder, cwd }
  const sides = [await resolveSide(a, id, deps), await resolveSide(b, id, deps)]

  for (const side of sides) {
    if (!side.ok) {
      console.log(side.message)

      return 1
    }
  }
  const [before, after] = sides.map(s => (s.ok ? s.side : undefined!))
  const result = diffFlows(before!.flow, after!.flow)

  if (opts.json) console.log(JSON.stringify(result, null, 2))
  else for (const line of formatFlowDiff(id, before!, after!, result, opts)) console.log(line)

  return 0
}

// fl0 flows history <id>: the Flow's versions newest first, folded with its Runs; --from-git records the versions only git has.
async function history(id: string, opts: { all?: boolean; json?: boolean; fromGit?: boolean }): Promise<number> {
  const db = openDb(dbPath, dbOptions)
  const versions = new FlowVersions(db)

  if (opts.fromGit) {
    const entry = await folder.get(id)
    if (!entry) {
      console.log(`no Flow ${id} in the folder`)

      return 1
    }
    const result = importFromGit(entry.file, id, versions)
    if (!result.ok) {
      console.log(`${cwd} is not a git repo`)

      return 1
    }
    const parts = [...(result.known ? [`${result.known} already known`] : []), ...(result.invalid ? [`${result.invalid} not a valid Flow`] : []), ...(result.other ? [`${result.other} of another Flow`] : [])]
    console.log(`imported ${result.imported} version${result.imported === 1 ? "" : "s"}${parts.length ? ` (${parts.join(", ")})` : ""}`)

    return 0
  }

  // Reading the file records its graph, as the canvas does, so a hand edit shows up here and can be restored over.
  const entry = await folder.get(id)
  if (entry?.ok) versions.see(entry.flow, { source: "file" })
  const stored = versions.list(id).map(versionSummary)
  if (stored.length === 0 && !entry) {
    console.log(`no Flow ${id} in the folder or its history`)

    return 1
  }
  const folded = historyOf(stored, new SqliteEventLog(db).runs().filter(run => run.flowId === id))

  if (opts.json) console.log(JSON.stringify(folded.rows, null, 2))
  else for (const line of formatHistory(id, folded, { all: opts.all, now: new Date() })) console.log(line)

  return 0
}

// fl0 flows restore <id> <version>: writes an old version's graph as the next version, for the person to commit like any change.
async function restore(id: string, version: string): Promise<number> {
  const n = Number(version)
  if (!Number.isInteger(n) || n < 1) {
    console.log(`${version} is not a version: give a whole number, such as 12`)

    return 1
  }
  const result = await restoreVersion({ flows: folder, versions: new FlowVersions(openDb(dbPath, dbOptions)) }, id, n)
  if (result.ok) {
    console.log(`restored ${id} v${n} as v${result.flow.version}`)

    return 0
  }
  const messages: Record<typeof result.reason, string> = {
    "not found": `${id} has no version ${n}`,
    "no file": `no Flow ${id} in the folder: restore writes over its file, so it must have one`,
    unreadable: `${id}.json isn't a valid Flow: fix it with fl0 validate, then restore again`,
    unrecorded: `${id}.json holds a graph that isn't in the history, so restoring would lose it: run fl0 flows history ${id} to record it, then restore again`,
    invalid: `v${n} of ${id} is not a valid Flow today`,
    stale: `${id}.json changed while restoring: restore again`,
  }
  console.log(messages[result.reason])
  if (result.reason === "invalid") for (const i of result.issues) console.log(`  ${i.path || "(root)"}: ${i.message}`)

  return 1
}

export const flowsCommand: CliCommand = {
  name: "flows",
  similar: ["list", "ls"],
  register: program => {
    const command = program.command("flows")
      .description("list each Flow with its triggers")
      .argument("[files...]", "Flow files; every Flow in the folder when none is named")
      .action(exits(flows))

    command.command("on")
      .description("let a Flow's triggers start Runs again")
      .argument("<id>", "the Flow's id")
      .action(exits((id: string) => switchFlow(id, true)))

    command.command("off")
      .description("stop a Flow's triggers starting Runs; Runs going or waiting carry on, and fl0 run still starts one")
      .argument("<id>", "the Flow's id")
      .action(exits((id: string) => switchFlow(id, false)))

    command.command("diff")
      .description("show what changed between two versions of a Flow, Node by Node")
      .argument("<id>", "the Flow's id")
      .argument("<a>", "a version, such as 17, or a path to a Flow file")
      .argument("[b]", "a version or a path; the Flow's file as it is now when left out")
      .option("--prompts", "print each changed text field as a unified diff")
      .option("--layout", "list the Nodes that moved")
      .option("--json", "print the diff as JSON")
      .action(exits(diff))

    command.command("history")
      .description("list a Flow's versions, newest first, with their Runs")
      .argument("<id>", "the Flow's id")
      .option("--all", "list every version, not only the 10 newest")
      .option("--json", "print the rows as JSON")
      .option("--from-git", "record the versions of the Flow's file that only git has")
      .action(exits(history))

    command.command("restore")
      .description("write an old version of a Flow as its next version, for you to commit")
      .argument("<id>", "the Flow's id")
      .argument("<version>", "the version to restore, such as 12")
      .action(exits(restore))

    return command
  },
}
