import { FlowVersions, SqliteEventLog, openDb, versionSummary } from "@fl0/db"
import { diffFlows } from "@fl0/graph"
import { adapters } from "../../adapters.ts"
import { formatFlowDiff, resolveSide, type FormatOptions } from "../../flow-diff.ts"
import { formatHistory, historyOf } from "../../flow-history.ts"
import { describeFlows } from "../../flows.ts"
import { importFromGit } from "../../git-history.ts"
import { dbOptions, dbPath } from "../../paths.ts"
import { exits, type CliCommand } from "../command.ts"
import { cwd, flowEntries, folder } from "../context.ts"

// fl0 flows [flows/*.json]: lists each flow with its triggers, and exits 0 even for invalid ones because listing isn't validating.
async function flows(files: string[]): Promise<number> {
  const entries = await flowEntries(files)

  for (const line of describeFlows(entries, adapters)) console.log(line)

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

  const stored = versions.list(id).map(versionSummary)
  if (stored.length === 0 && !(await folder.get(id))) {
    console.log(`no Flow ${id} in the folder or its history`)

    return 1
  }
  const folded = historyOf(stored, new SqliteEventLog(db).runs().filter(run => run.flowId === id))

  if (opts.json) console.log(JSON.stringify(folded.rows, null, 2))
  else for (const line of formatHistory(id, folded, { all: opts.all, now: new Date() })) console.log(line)

  return 0
}

export const flowsCommand: CliCommand = {
  name: "flows",
  similar: ["list", "ls"],
  register: program => {
    const command = program.command("flows")
      .description("list each Flow with its triggers")
      .argument("[files...]", "Flow files; every Flow in the folder when none is named")
      .action(exits(flows))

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

    return command
  },
}
