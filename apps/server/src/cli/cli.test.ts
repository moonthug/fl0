import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { tmpdir, userInfo } from "node:os"
import { join, resolve } from "node:path"
import { FlowVersions, SqliteEventLog, openDb } from "@fl0/db"
import { diffFlows, Flow } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import { bugFix } from "../bug-fix.fixture.ts"
import { formatFlowDiff, shortHash, type Side } from "../flow-diff.ts"
import { nearest } from "./suggest.ts"

const side = (v: 17 | 18): Side => ({ label: `v${v} (${shortHash(bugFix(v))})`, flow: bugFix(v) })

const server = resolve(import.meta.dirname, "../..")
// Each test starts the CLI through tsx a few times, which takes seconds apiece when every package's tests share the machine.
const SPAWNS = 120_000
const COMMANDS = ["init", "up", "down", "validate", "flows", "run", "runs", "replay", "scorecard", "watch", "stop", "limit", "retry", "move-db", "release", "browse", "config"]

// A fl0.yaml folder of its own, with its database where fl0 keeps it.
function newFolder() {
  const dir = mkdtempSync(join(tmpdir(), "fl0-cli-"))
  mkdirSync(join(dir, "home"))
  mkdirSync(join(dir, ".fl0/flows"), { recursive: true })
  writeFileSync(join(dir, "fl0.yaml"), "")

  return { dir, log: new SqliteEventLog(openDb(join(dir, ".fl0/fl0.sqlite"))) }
}

const fl0 = (...args: string[]) => fl0In(newFolder().dir, ...args)

// The CLI in dir, with an explicit env so nothing from this machine's shell reaches it.
function fl0In(dir: string, ...args: string[]) {
  const result = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", ...args], {
    cwd: server,
    env: { PATH: process.env.PATH!, HOME: join(dir, "home"), FL0_CWD: dir },
    encoding: "utf8",
  })

  return { code: result.status, out: result.stdout, err: result.stderr, dir }
}

describe("fl0 on the command line", () => {
  it.each([["runs"], ["stop", "run-1"], ["replay", "run-1"]])("refuses a database another folder's fl0 owns in one line, with no stack trace: %s", (...args) => {
    const [mine, theirs] = [newFolder(), newFolder()]
    // This folder's fl0.yaml points at the other folder's database, which that folder has claimed.
    openDb(join(theirs.dir, ".fl0/fl0.sqlite"), { folder: theirs.dir }).$client.close()
    writeFileSync(join(mine.dir, "fl0.yaml"), `db: ${join(theirs.dir, ".fl0/fl0.sqlite")}\n`)
    const { code, out, err } = fl0In(mine.dir, ...args)

    expect(code).toBe(1)
    expect(out).toContain(`belongs to the fl0 in ${realpathSync(theirs.dir)}`)
    expect(out.trim().split("\n")).toHaveLength(1)
    expect(err).not.toMatch(/\n\s+at /)
  }, SPAWNS)

  it("lists every command with one line each", () => {
    const { code, out } = fl0("--help")
    const listed = out.split("Commands:\n")[1]!.trimEnd().split("\n")

    expect(code).toBe(0)
    expect(listed.map(line => line.trim().split(" ")[0])).toEqual([...COMMANDS, "help"])
  }, SPAWNS)

  it("shows a command's arguments", () => {
    const { code, out } = fl0("run", "--help")

    expect(code).toBe(0)
    expect(out).toMatch(/^Usage: fl0 run \[options\] <flow> \[pairs\.\.\.\]$/m)
    expect(out).toMatch(/^ {2}pairs +trigger data as key=value/m)
  }, SPAWNS)

  it("prints dev as its version in a development checkout", () => {
    const { code, out } = fl0("--version")

    expect(code).toBe(0)
    expect(out.trim()).toBe("dev")
  }, SPAWNS)

  it("points an unknown command to the one most likely meant, and exits 1", () => {
    const { code, err } = fl0("logs")

    expect(code).toBe(1)
    expect(err.trim()).toBe("error: unknown command 'logs'\n(Did you mean runs?)")
  }, SPAWNS)

  it("passes a command its arguments and options", () => {
    const { code, out, dir } = fl0("stop", "run-1", "--by", "build-bot")

    expect(code).toBe(1)
    expect(out.trim()).toBe(`no run run-1 in ${join(dir, ".fl0/fl0.sqlite")}`)
  }, SPAWNS)
})

describe("fl0 init", () => {
  it("takes --yes and --adapter", () => {
    const { code, out } = fl0("init", "--help")

    expect(code).toBe(0)
    expect(out).toMatch(/^ {2}-y, --yes +/m)
    expect(out).toMatch(/^ {2}--adapter <id> +/m)
  }, SPAWNS)

  it("points a script to --yes when there is no terminal to ask in", () => {
    const { code, out, dir } = fl0("init")

    expect(code).toBe(1)
    expect(out).toContain("fl0 init --yes")
    expect(readFileSync(join(dir, "fl0.yaml"), "utf8")).toBe("")
  }, SPAWNS)

  it("sets up a folder whose fl0.yaml the loader refuses, keeping what is in it", () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-cli-init-"))
    mkdirSync(join(dir, "home"))
    writeFileSync(join(dir, "fl0.yaml"), "# mine\nbogus: 1\n")

    const { code, out } = fl0In(dir, "init", "--yes")

    expect(code).toBe(0)
    expect(out).toMatch(/fl0 up/)
    expect(readFileSync(join(dir, "fl0.yaml"), "utf8")).toMatch(/^# mine\nbogus: 1\n/)
    expect(statSync(join(dir, ".fl0/.env")).mode & 0o777).toBe(0o600)
  }, SPAWNS)
})

describe("fl0 stop", () => {
  // A Run nobody drives, so stopping it records who did.
  const running = () => {
    const folder = newFolder()
    folder.log.append({ kind: "run.started", runId: "run-1", flowId: "t", flowVersion: 1, trigger: {} })

    return { ...folder, reason: () => folder.log.read("run-1").findLast(e => e.kind === "run.finished") }
  }

  it("records the name --by gives", () => {
    const run = running()

    expect(fl0In(run.dir, "stop", "run-1", "--by", "build-bot").code).toBe(0)
    expect(run.reason()).toMatchObject({ status: "stopped", reason: "stopped by build-bot" })
  }, SPAWNS)

  it("records the login name without --by, and keeps it out of its help", () => {
    const run = running()

    expect(fl0In(run.dir, "stop", "run-1").code).toBe(0)
    expect(run.reason()).toMatchObject({ reason: `stopped by ${userInfo().username}` })
    expect(fl0("stop", "--help").out).not.toContain("(default:")
  }, SPAWNS)

  it.each([["--by", ""], ["--by="]])("refuses an empty name, and leaves the Run as it was: %j", (...by) => {
    const run = running()
    const { code, err } = fl0In(run.dir, "stop", "run-1", ...by)

    expect(code).toBe(1)
    expect(err).toContain("a name is needed")
    expect(run.reason()).toBeUndefined()
  }, SPAWNS)
})

describe("fl0 limit", () => {
  const at = { x: 0, y: 0 }
  const flow = Flow.parse({
    id: "t", name: "T", version: 1, policy: { budgetUsd: 13 },
    nodes: [{ type: "trigger", id: "start", label: "Go", source: "manual", ...at }, { type: "script", id: "build", label: "Build", cmd: ["true"], retry: { maxAttempts: 3, on: ["script"] }, ...at }],
    edges: [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }],
  })
  // A Run nobody drives, on a Flow version fl0.db recorded, that has spent $11.20.
  const going = () => {
    const folder = newFolder()
    new FlowVersions(openDb(join(folder.dir, ".fl0/fl0.sqlite"))).see(flow, { source: "canvas" })
    folder.log.append({ kind: "run.started", runId: "4eb6a602-0000-4000-8000-000000000000", flowId: "t", flowVersion: 1, trigger: {} })
    folder.log.append({ kind: "node.finished", runId: "4eb6a602-0000-4000-8000-000000000000", nodeId: "build", output: {}, costUsd: 11.2 })

    return folder
  }

  it("raises a Run's budget by its first 8 characters, and shows the limits in force", () => {
    const run = going()

    const raised = fl0In(run.dir, "limit", "4eb6a602", "--budget", "25", "--attempts", "build=5", "--by", "sam")
    expect(raised).toMatchObject({ code: 0, out: "run 4eb6a602: budget $13 → $25, build attempts 3 → 5 ($11.20 spent)\n" })

    const shown = fl0In(run.dir, "limit", "4eb6a602")
    expect(shown.code).toBe(0)
    expect(shown.out).toMatch(/^budget {3}\$25 {12}\(Flow: \$13, set by sam \d\d:\d\d\)\nbuild {4}5 attempts {5}\(Flow: -, 3; attempts set by sam \d\d:\d\d\)\n$/)
  }, SPAWNS)

  it("refuses a budget below what the Run has spent, on stderr", () => {
    const run = going()
    const { code, err } = fl0In(run.dir, "limit", "4eb6a602", "--budget", "5")

    expect(code).toBe(1)
    expect(err).toContain("below the $11.20 the Run has spent")
  }, SPAWNS)
})

describe("fl0 retry", () => {
  const at = { x: 0, y: 0 }
  const flow = Flow.parse({
    id: "t", name: "T", version: 1, policy: { budgetUsd: 13 },
    nodes: [{ type: "trigger", id: "start", label: "Go", source: "manual", ...at }, { type: "script", id: "build", label: "Build", cmd: ["true"], ...at }],
    edges: [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }],
  })
  const runId = "4eb6a602-0000-4000-8000-000000000000"
  // A finished Run on a Flow version fl0.db recorded, whose build failed after spending `spent`, in a shared workspace.
  const ended = (status: "failed" | "succeeded", spent: number) => {
    const folder = newFolder()
    new FlowVersions(openDb(join(folder.dir, ".fl0/fl0.sqlite"))).see(flow, { source: "file" })
    folder.log.append({ kind: "run.started", runId, flowId: "t", flowVersion: 1, trigger: {} })
    folder.log.append({ kind: "workspace.opened", runId, workspace: { type: "shared", path: folder.dir } })
    folder.log.append({ kind: "node.started", runId, nodeId: "start" })
    folder.log.append({ kind: "node.finished", runId, nodeId: "start", output: {}, costUsd: 0 })
    folder.log.append({ kind: "edge.taken", runId, edgeId: "s-b", traversal: 1 })
    folder.log.append({ kind: "node.started", runId, nodeId: "build" })
    folder.log.append({ kind: status === "failed" ? "node.failed" : "node.finished", runId, nodeId: "build", reason: "broke", output: {}, costUsd: spent } as never)
    folder.log.append({ kind: "run.finished", runId, status, ...(status === "failed" && { reason: "build: broke" }) })

    return folder
  }

  it("carries a failed Run on from the Node that failed, and follows it to its end", () => {
    const run = ended("failed", 2)
    const { code, out } = fl0In(run.dir, "retry", "4eb6a602", "--budget", "20", "--by", "sam")

    expect(code).toBe(0)
    expect(out).toContain("run 4eb6a602: retrying from build · budget $13 → $20 · 1 Node kept\nNot undone:")
    expect(run.log.runs()).toMatchObject([{ id: runId, status: "succeeded", costUsd: 2 }])
    expect(run.log.read(runId).filter(e => e.kind === "run.started")).toHaveLength(1)
  }, 30_000)

  it("takes --no-cache, recorded on the retry", () => {
    const run = ended("failed", 2)
    const { code } = fl0In(run.dir, "retry", "4eb6a602", "--no-cache", "--by", "sam")

    expect(code).toBe(0)
    expect(run.log.read(runId).find(e => e.kind === "run.retried")).toMatchObject({ noCache: true })
  }, 30_000)

  it("refuses a Run that succeeded, with exit 1", () => {
    const { code, err } = fl0In(ended("succeeded", 1).dir, "retry", "4eb6a602")

    expect(code).toBe(1)
    expect(err).toBe("run 4eb6a602 succeeded; there is nothing to retry\n")
  }, 30_000)

  it("refuses a Run stopped on its budget until given more", () => {
    const { code, err } = fl0In(ended("failed", 13).dir, "retry", "4eb6a602")

    expect(code).toBe(1)
    expect(err).toBe("run 4eb6a602 stopped on its budget ($13 of $13 spent); add --budget to give it more\n")
  }, 30_000)

  it("refuses --from a Node that never started", () => {
    const { code, err } = fl0In(ended("failed", 1).dir, "retry", "4eb6a602", "--from", "nope")

    expect(code).toBe(1)
    expect(err).toContain("nope never started in this Run")
  }, 30_000)
})

describe("fl0 run with a Subflow", () => {
  it("refuses one that works in its parent's workspace, and says why", () => {
    const { dir, log } = newFolder()
    writeFileSync(join(dir, ".fl0/flows/sub.json"), JSON.stringify({ id: "sub", name: "Sub", version: 1, kind: "subflow", policy: { budgetUsd: 1 }, workspace: { type: "inherit" }, nodes: [
      { type: "trigger", id: "start", label: "Start", source: "manual", x: 0, y: 0 },
      { type: "end", id: "done", label: "Done", x: 200, y: 0 },
    ], edges: [{ id: "start-done", from: { node: "start", port: "out" }, to: { node: "done", port: "in" } }] }))

    const { code, out } = fl0In(dir, "run", "sub")
    expect(code).toBe(1)
    expect(out).toContain(`"sub" works in its parent's workspace, so it only runs from a subflow Node`)
    expect(log.runs()).toEqual([])
  }, SPAWNS)
})

describe("fl0 flows on and off", () => {
  const flow = { id: "t", name: "T", version: 1, policy: { budgetUsd: 1 }, nodes: [
    { type: "trigger", id: "start", label: "Start", source: "manual", x: 0, y: 0 },
    { type: "end", id: "done", label: "Done", x: 200, y: 0 },
  ], edges: [{ id: "start-done", from: { node: "start", port: "out" }, to: { node: "done", port: "in" } }] }

  it("takes --no-cache, recorded on the Run", () => {
    const { dir, log } = newFolder()
    writeFileSync(join(dir, ".fl0/flows/t.json"), JSON.stringify(flow))

    expect(fl0In(dir, "run", "t", "--no-cache").code).toBe(0)
    expect(log.runs().map(r => log.read(r.id)[0])).toMatchObject([{ kind: "run.started", noCache: true }])
  }, SPAWNS)

  it("switches a Flow off in this fl0's database, says so, and lists it off; fl0 run still starts it, marked", () => {
    const { dir, log } = newFolder()
    writeFileSync(join(dir, ".fl0/flows/t.json"), JSON.stringify(flow))

    const off = fl0In(dir, "flows", "off", "t")
    expect(off.code).toBe(0)
    expect(off.out).toMatch(/^t is off \(by .+, at .+\)$/m)
    expect(fl0In(dir, "flows").out).toMatch(/^t {2}off$/m)

    expect(fl0In(dir, "run", "t").code).toBe(0)
    expect(log.runs().map(r => log.read(r.id)[0])).toMatchObject([{ kind: "run.started", startedWhileOff: true }])

    expect(fl0In(dir, "flows", "on", "t").out).toMatch(/^t is on /m)
    expect(fl0In(dir, "flows").out).toMatch(/^t {2}on$/m)
    expect(fl0In(dir, "flows", "off", "nope").code).toBe(1)
  }, SPAWNS)
})

describe("fl0 validate across Flows", () => {
  const node = (fields: Record<string, unknown>) => ({ x: 0, y: 0, ...fields })
  const start = node({ type: "trigger", id: "start", label: "Start", source: "manual" })
  const child = { id: "child", name: "Child", version: 1, policy: { budgetUsd: 1 }, workspace: { type: "inherit" }, nodes: [start, node({ type: "end", id: "done", label: "Done" })], edges: [{ id: "s-d", from: { node: "start", port: "out" }, to: { node: "done", port: "in" } }] }
  const parent = (concurrency: number) => ({ id: "parent", name: "Parent", version: 1, policy: { budgetUsd: 1 }, nodes: [
    start,
    node({ type: "subflow", id: "each", label: "Each", flow: "child", each: "trigger.items", concurrency }),
    node({ type: "end", id: "done", label: "Done" }),
  ], edges: [{ id: "s-e", from: { node: "start", port: "out" }, to: { node: "each", port: "in" } }, { id: "e-d", from: { node: "each", port: "out" }, to: { node: "done", port: "in" } }] })
  const folderWith = (concurrency: number) => {
    const { dir } = newFolder()
    writeFileSync(join(dir, ".fl0/flows/child.json"), JSON.stringify(child))
    writeFileSync(join(dir, ".fl0/flows/parent.json"), JSON.stringify(parent(concurrency)))

    return dir
  }

  it("refuses concurrency over 1 on a subflow whose child works in its parent's workspace", () => {
    const { code, out } = fl0In(folderWith(2), "validate")

    expect(code).toBe(1)
    expect(out).toContain(`parent nodes.each.concurrency: "child" works in its parent's workspace, so its child Runs can't go side by side`)
    expect(fl0In(folderWith(1), "validate").code).toBe(0)
  }, SPAWNS)
})

describe("fl0 run", () => {
  // A Flow that only starts and ends, so a Run of it records its trigger data and succeeds.
  const flow = { id: "t", name: "T", version: 1, policy: { budgetUsd: 1 }, nodes: [
    { type: "trigger", id: "start", label: "Start", source: "manual", x: 0, y: 0 },
    { type: "end", id: "done", label: "Done", x: 200, y: 0 },
  ], edges: [{ id: "start-done", from: { node: "start", port: "out" }, to: { node: "done", port: "in" } }] }
  const folderWithFlow = () => {
    const folder = newFolder()
    writeFileSync(join(folder.dir, ".fl0/flows/t.json"), JSON.stringify(flow))

    return folder
  }

  it("gives the trigger its key=value pairs: a value may hold =, a dotted key nests, and a key starting with - goes after --", () => {
    const { dir, log } = folderWithFlow()
    const { code } = fl0In(dir, "run", "t", "a=b=c", "issue.key=PROJ-1", "--", "--x=1")

    expect(code).toBe(0)
    expect(log.read(log.runs()[0]!.id)[0]).toMatchObject({ kind: "run.started", trigger: { a: "b=c", issue: { key: "PROJ-1" }, "--x": "1" } })
  }, SPAWNS)

  it("refuses a key starting with - before --, as an option it doesn't know", () => {
    const { dir, log } = folderWithFlow()
    const { code, err } = fl0In(dir, "run", "t", "--x=1")

    expect(code).toBe(1)
    expect(err.trim()).toBe("error: unknown option '--x=1'")
    expect(log.runs()).toEqual([])
  }, SPAWNS)

  describe("limits", () => {
    // start → check → done, with an agent reached only when the trigger asks for it, so no Run here calls a model.
    const limited = { id: "l", name: "L", version: 1, policy: { budgetUsd: 1 }, nodes: [
      { type: "trigger", id: "start", label: "Start", source: "manual", x: 0, y: 0 },
      { type: "agent", id: "build", label: "Build", prompt: "go", output: { type: "object" }, x: 200, y: 100 },
      { type: "script", id: "check", label: "Check", cmd: ["true"], x: 200, y: 0 },
      { type: "end", id: "done", label: "Done", x: 400, y: 0 },
    ], edges: [
      { id: "start-check", from: { node: "start", port: "out" }, to: { node: "check", port: "in" } },
      { id: "start-build", from: { node: "start", port: "out" }, to: { node: "build", port: "in" }, when: "trigger.build = 'yes'" },
      { id: "check-done", from: { node: "check", port: "out" }, to: { node: "done", port: "in" } },
      { id: "build-done", from: { node: "build", port: "out" }, to: { node: "done", port: "in" } },
    ] }
    const folderWithLimited = () => {
      const folder = newFolder()
      writeFileSync(join(folder.dir, ".fl0/flows/l.json"), JSON.stringify(limited))

      return folder
    }

    it("documents --budget, --node-budget and --attempts", () => {
      const { code, out } = fl0("run", "--help")

      expect(code).toBe(0)
      expect(out).toMatch(/^ {2}--budget <usd> +.+/m)
      expect(out).toMatch(/^ {2}--node-budget <node=usd> +.+/m)
      expect(out).toMatch(/^ {2}--attempts <node=n> +.+/m)
    }, SPAWNS)

    it("logs --budget in a run.limits event straight after run.started, by the login name", () => {
      const { dir, log } = folderWithLimited()
      const { code } = fl0In(dir, "run", "l", "--budget", "40")

      expect(code).toBe(0)
      const events = log.read(log.runs()[0]!.id)
      expect(events[0]!.kind).toBe("run.started")
      expect(events[1]).toEqual(expect.objectContaining({ kind: "run.limits", budgetUsd: 40, by: userInfo().username }))
      expect(events[1]).not.toHaveProperty("nodes")
    }, SPAWNS)

    it("logs every --node-budget and --attempts, which can each be given more than once", () => {
      const { dir, log } = folderWithLimited()
      const { code } = fl0In(dir, "run", "l", "--node-budget", "build=8", "--attempts", "build=5", "--attempts", "check=3")

      expect(code).toBe(0)
      const events = log.read(log.runs()[0]!.id)
      expect(events[1]).toEqual(expect.objectContaining({ kind: "run.limits", nodes: { build: { budgetUsd: 8, maxAttempts: 5 }, check: { maxAttempts: 3 } } }))
      expect(events[1]).not.toHaveProperty("budgetUsd")
    }, SPAWNS)

    it("logs no run.limits event without the options", () => {
      const { dir, log } = folderWithLimited()
      const { code } = fl0In(dir, "run", "l")

      expect(code).toBe(0)

      expect(log.read(log.runs()[0]!.id).some(e => e.kind === "run.limits")).toBe(false)
    }, SPAWNS)

    it.each([
      [["--node-budget", "nope=2"], `no node "nope" in l`],
      [["--attempts", "nope=2"], `no node "nope" in l`],
      [["--budget", "0"], `--budget 0: a budget must be a positive number of dollars`],
      [["--budget", "-1"], `--budget -1: a budget must be a positive number of dollars`],
      [["--budget", "abc"], `--budget abc: a budget must be a positive number of dollars`],
      [["--node-budget", "build=0"], `--node-budget build=0: a budget must be a positive number of dollars`],
      [["--node-budget", "build"], `--node-budget build: give it as node=value`],
      [["--attempts", "build=0"], `--attempts build=0: attempts must be a whole number of 1 or more`],
      [["--attempts", "build=1.5"], `--attempts build=1.5: attempts must be a whole number of 1 or more`],
      [["--node-budget", "check=2"], `--node-budget check=2: check is a script node, and only an agent node has a budget`],
      [["--attempts", "done=2"], `--attempts done=2: done is an end node, which has no retry`],
    ])("refuses %j before the Run starts", (args, message) => {
      const { dir, log } = folderWithLimited()
      const { code, out } = fl0In(dir, "run", "l", ...args)

      expect(code).toBe(1)
      expect(out).toContain(message)
      expect(log.runs()).toEqual([])
    }, SPAWNS)

    describe("from fl0.yaml", () => {
      const yaml = "limits:\n  ticket-to-pr:\n    budgetUsd: 40\n    nodes:\n      build: { maxAttempts: 5 }\n"
      const folderWithTicketToPr = (config = yaml) => {
        const folder = newFolder()
        writeFileSync(join(folder.dir, ".fl0/flows/ticket-to-pr.json"), JSON.stringify({ ...limited, id: "ticket-to-pr" }))
        writeFileSync(join(folder.dir, "fl0.yaml"), config)

        return folder
      }

      it("logs fl0.yaml's limits first, and --budget on top keeps fl0.yaml's Node limits", () => {
        const { dir, log } = folderWithTicketToPr()
        const { code } = fl0In(dir, "run", "ticket-to-pr", "--budget", "3")

        expect(code).toBe(0)
        const runId = log.runs()[0]!.id
        const events = log.read(runId)
        expect(events[1]).toEqual(expect.objectContaining({ kind: "run.limits", budgetUsd: 40, nodes: { build: { maxAttempts: 5 } }, by: "fl0.yaml" }))
        expect(events[2]).toEqual(expect.objectContaining({ kind: "run.limits", budgetUsd: 3, by: userInfo().username }))

        const shown = fl0In(dir, "limit", runId)
        expect(shown.code, shown.err).toBe(0)
        const [budget, build] = shown.out.trim().split("\n")
        expect(budget).toMatch(new RegExp(`^budget +\\$3 +\\(Flow: \\$1, set by ${userInfo().username} \\d\\d:\\d\\d\\)$`))
        expect(build).toMatch(/^build +\$2, 5 attempts +\(Flow: \$2, -; attempts from fl0\.yaml\)$/)
      }, SPAWNS)

      it.each([
        ["limits:\n  bug-fix:\n    budgetUsd: 40\n", "limits.bug-fix: no Flow bug-fix in"],
        ["limits:\n  ticket-to-pr:\n    nodes:\n      deploy: { maxAttempts: 2 }\n", "limits.ticket-to-pr.nodes.deploy: ticket-to-pr has no Node deploy"],
        ["limits:\n  ticket-to-pr:\n    nodes:\n      check: { budgetUsd: 2 }\n", "limits.ticket-to-pr.nodes.check.budgetUsd: check is a script node, and only an agent node has a budget"],
        ["limits:\n  ticket-to-pr:\n    nodes:\n      start: { maxAttempts: 2 }\n", "limits.ticket-to-pr.nodes.start.maxAttempts: start is a trigger node, which has no retry"],
        ["flows:\n  off: [ticket-to-p]\n", "flows.off: no Flow ticket-to-p in"],
      ])("fl0 validate refuses %j", (config, message) => {
        const { code, out } = fl0In(folderWithTicketToPr(config).dir, "validate")

        expect(code).toBe(1)
        expect(out).toContain("✗ fl0.yaml")
        expect(out).toContain(message)
      }, SPAWNS)

      it("fl0 validate passes limits every Flow and Node can take", () => {
        const { code, out } = fl0In(folderWithTicketToPr().dir, "validate")

        expect(code, out).toBe(0)
      }, SPAWNS)

      it("fl0 config lists them", () => {
        const { code, out } = fl0In(folderWithTicketToPr().dir, "config")

        expect(code).toBe(0)
        expect(out).toMatch(/^limits\.ticket-to-pr\.budgetUsd\s+40\s+fl0\.yaml$/m)
        expect(out).toMatch(/^limits\.ticket-to-pr\.nodes\.build\.maxAttempts\s+5\s+fl0\.yaml$/m)
      }, SPAWNS)
    })
  })
})

describe("fl0 replay", () => {
  // start → check → pass or fail, by what check printed.
  const flow = (passWhen: string) => ({ id: "t", name: "T", version: 1, policy: { budgetUsd: 1 }, nodes: [
    { type: "trigger", id: "start", label: "Start", source: "manual", x: 0, y: 0 },
    { type: "script", id: "check", label: "Check", cmd: ["true"], x: 200, y: 0 },
    { type: "end", id: "pass", label: "Pass", x: 400, y: 0 },
    { type: "end", id: "fail", label: "Fail", x: 400, y: 200 },
  ], edges: [
    { id: "start-check", from: { node: "start", port: "out" }, to: { node: "check", port: "in" } },
    { id: "check-pass", from: { node: "check", port: "out" }, to: { node: "pass", port: "in" }, when: passWhen },
    { id: "check-fail", from: { node: "check", port: "out" }, to: { node: "fail", port: "in" }, when: `$not(${passWhen})` },
  ] })
  // Two finished Runs of the Flow as fl0 records them, one that printed ok and one that printed no, and one still running.
  const recorded = () => {
    const folder = newFolder()
    writeFileSync(join(folder.dir, ".fl0/flows/t.json"), JSON.stringify(flow('output.stdout = "ok"')))
    for (const [runId, stdout, edgeId, end] of [["run-ok", "ok", "check-pass", "pass"], ["run-no", "no", "check-fail", "fail"]] as const) {
      folder.log.append({ kind: "run.started", runId, flowId: "t", flowVersion: 1, trigger: {} })
      folder.log.append({ kind: "node.finished", runId, nodeId: "start", output: {}, costUsd: 0, port: "out" })
      folder.log.append({ kind: "edge.taken", runId, edgeId: "start-check", traversal: 1 })
      folder.log.append({ kind: "node.finished", runId, nodeId: "check", output: { stdout }, costUsd: 0, port: "out" })
      folder.log.append({ kind: "edge.taken", runId, edgeId, traversal: 1 })
      folder.log.append({ kind: "node.finished", runId, nodeId: end, output: { outcome: "succeeded" }, costUsd: 0 })
      folder.log.append({ kind: "run.finished", runId, status: "succeeded" })
    }
    // A Run that failed, was retried from check and succeeded: two passes, which replay doesn't compare.
    folder.log.append({ kind: "run.started", runId: "run-re", flowId: "t", flowVersion: 1, trigger: {} })
    folder.log.append({ kind: "node.finished", runId: "run-re", nodeId: "start", output: {}, costUsd: 0, port: "out" })
    folder.log.append({ kind: "edge.taken", runId: "run-re", edgeId: "start-check", traversal: 1 })
    folder.log.append({ kind: "node.failed", runId: "run-re", nodeId: "check", reason: "boom" })
    folder.log.append({ kind: "run.finished", runId: "run-re", status: "failed", reason: "check failed" })
    folder.log.append({ kind: "run.retried", runId: "run-re", from: "check", by: "alex" })
    folder.log.append({ kind: "node.finished", runId: "run-re", nodeId: "check", output: { stdout: "ok" }, costUsd: 0, port: "out" })
    folder.log.append({ kind: "edge.taken", runId: "run-re", edgeId: "check-pass", traversal: 1 })
    folder.log.append({ kind: "node.finished", runId: "run-re", nodeId: "pass", output: { outcome: "succeeded" }, costUsd: 0 })
    folder.log.append({ kind: "run.finished", runId: "run-re", status: "succeeded" })
    // Retried and still going: its first run.finished doesn't end it.
    folder.log.append({ kind: "run.started", runId: "run-again", flowId: "t", flowVersion: 1, trigger: {} })
    folder.log.append({ kind: "node.failed", runId: "run-again", nodeId: "start", reason: "boom" })
    folder.log.append({ kind: "run.finished", runId: "run-again", status: "failed", reason: "start failed" })
    folder.log.append({ kind: "run.retried", runId: "run-again", from: "start", by: "alex" })
    folder.log.append({ kind: "run.started", runId: "run-open", flowId: "t", flowVersion: 1, trigger: {} })
    // A Flow that passes whatever check printed, so only the Run that printed no changes its path.
    writeFileSync(join(folder.dir, "lenient.json"), JSON.stringify(flow("true")))

    return folder
  }
  const lastLine = (out: string) => out.trimEnd().split("\n").at(-1)

  it("exits 0 and prints the path a Run took when the Flow still takes it", () => {
    const { code, out } = fl0In(recorded().dir, "replay", "run-ok")

    expect(out).toMatch(/^ {2}edge check-pass #1 +edge check-pass #1$/m)
    expect(lastLine(out)).toBe("same path")
    expect(code).toBe(0)
  }, SPAWNS)

  it("exits 1 and names the first Edge that differs in the Flow --flow gives", () => {
    const { code, out } = fl0In(recorded().dir, "replay", "run-no", "--flow", "lenient.json")

    expect(lastLine(out)).toBe("diverged: edge taken differs after check (run 1): recorded check-fail #1, replayed check-pass #1")
    expect(code).toBe(1)
  }, SPAWNS)

  it("replays every finished Run of a Flow with --all, and exits 1 if any diverges", () => {
    const { dir } = recorded()
    const same = fl0In(dir, "replay", "--all", "t")
    const changed = fl0In(dir, "replay", "--all", "t", "--flow", "lenient.json")

    expect(same.out.trim().split("\n").filter(l => !l.includes("skipped"))).toEqual(["run-ok same path", "run-no same path"])
    expect(same.out).toContain("run-re skipped: retried\n")
    expect(same.code).toBe(0)
    expect(changed.out).toContain("run-ok same path\nrun-no diverged: edge taken differs after check (run 1): recorded check-fail #1, replayed check-pass #1\n")
    expect(changed.out).toMatch(/^≠ edge check-fail #1 +edge check-pass #1$/m)
    expect(changed.code).toBe(1)
  }, SPAWNS)

  it.each([
    [["replay", "run-open"], "run run-open has not finished"],
    [["replay", "run-again"], "run run-again has not finished"],
    [["replay", "run-re"], "run run-re was retried, so its path has two passes; replay compares one"],
    [["replay", "run-9"], "no run run-9 in"],
    [["replay"], "give a run id, or --all <flowId>"],
    [["replay", "run-ok", "--all", "t"], "give a run id, or --all <flowId>"],
    [["replay", "run-ok", "--flow", "missing.json"], "missing.json is not a valid Flow"],
  ])("exits 1 without replaying: %j", (args, message) => {
    const { code, out } = fl0In(recorded().dir, ...args)

    expect(out).toContain(message)
    expect(code).toBe(1)
  }, SPAWNS)
})

describe("fl0 scorecard", () => {
  // Three finished Runs of Flow t over two versions, none with a PR, so GitHub is never asked.
  const recorded = () => {
    const folder = newFolder()
    for (const [runId, flowVersion, status] of [["run-1", 1, "succeeded"], ["run-2", 1, "failed"], ["run-3", 2, "failed"]] as const) {
      folder.log.append({ kind: "run.started", runId, flowId: "t", flowVersion, trigger: {} })
      if (status === "failed") folder.log.append({ kind: "node.failed", runId, nodeId: "build", reason: "boom", costUsd: 1.5 })
      folder.log.append({ kind: "run.finished", runId, status })
    }
    folder.log.append({ kind: "run.started", runId: "run-open", flowId: "t", flowVersion: 2, trigger: {} })

    return folder
  }
  const rows = (out: string) => out.trimEnd().split("\n").map(line => line.split(/\s{2,}/).slice(0, 7))

  it("prints one row per Flow version that has finished Runs", () => {
    const { code, out } = fl0In(recorded().dir, "scorecard", "t")

    expect(rows(out)).toEqual([
      ["version", "runs", "succeeded", "failed", "stuck", "stopped", "ended at"],
      ["v1", "2", "1/2", "1/2", "0/2", "0/2", "build (1)"],
      ["v2", "1", "0/1", "1/1", "0/1", "0/1", "build (1)"],
    ])
    expect(code).toBe(0)
  }, SPAWNS)

  it("scores only the newest N Runs with --last", () => {
    const { out } = fl0In(recorded().dir, "scorecard", "t", "--last", "1")

    expect(rows(out).slice(1)).toEqual([["v2", "1", "0/1", "1/1", "0/1", "0/1", "build (1)"]])
  }, SPAWNS)

  it("says so when the Flow has no finished Runs", () => {
    const { code, out } = fl0In(recorded().dir, "scorecard", "other")

    expect(out).toBe("no finished runs of other\n")
    expect(code).toBe(0)
  }, SPAWNS)

  it.each([["0"], ["two"], ["1.5"]])("exits 1 when --last is not a positive whole number: %s", last => {
    const { code, out } = fl0In(recorded().dir, "scorecard", "t", "--last", last)

    expect(out).toContain("--last takes a positive whole number")
    expect(code).toBe(1)
  }, SPAWNS)
})

describe("the command most likely meant", () => {
  const commands = COMMANDS.map(name => ({ name, similar: name === "runs" ? ["logs"] : [] }))

  it("is the one that lists the word typed, before any spelled alike", () => {
    expect(nearest("logs", commands)).toBe("runs")
  })

  it("doesn't care about case", () => {
    expect(nearest("LOGS", commands)).toBe("runs")
    expect(nearest("VALDATE", commands)).toBe("validate")
  })

  it("is none for a word so short that every command is as close", () => {
    expect(nearest("rm", commands)).toBeUndefined()
    expect(nearest("", commands)).toBeUndefined()
  })

  it("is otherwise the nearest spelling, or none when nothing is close", () => {
    expect(nearest("valdate", commands)).toBe("validate")
    expect(nearest("xyzzy", commands)).toBeUndefined()
  })
})

describe("fl0 flows diff", () => {
  // bug-fix v17 and v18 in the history, and v18 as the Flow's file.
  const folderWithVersions = () => {
    const folder = newFolder()
    const versions = new FlowVersions(openDb(join(folder.dir, ".fl0/fl0.sqlite")))
    versions.see(bugFix(17), { source: "canvas" })
    versions.see(bugFix(18), { source: "canvas" })
    writeFileSync(join(folder.dir, ".fl0", "flows", "bug-fix.json"), JSON.stringify(bugFix(18)))

    return folder
  }

  it("prints what changed between two versions, Node by Node, and exits 0", () => {
    const { code, out } = fl0In(folderWithVersions().dir, "flows", "diff", "bug-fix", "17", "18")

    expect(code).toBe(0)
    expect(out.trimEnd().split("\n")).toEqual(formatFlowDiff("bug-fix", side(17), side(18), diffFlows(bugFix(17), bugFix(18)), {}))
    expect(out).toContain("Nodes   + give-up       end  failed \"review loop exhausted\"\n")
    expect(out).toContain("Policy  budgetUsd     20 → 25\n")
  }, SPAWNS)

  it("prints the prompt's hunks with --prompts", () => {
    const { code, out } = fl0In(folderWithVersions().dir, "flows", "diff", "bug-fix", "17", "18", "--prompts")

    expect(code).toBe(0)
    expect(out).toContain("@@ -1,4 +1,8 @@\n")
    expect(out).toContain("-Check the docs.\n")
    expect(out).toContain("+Check the changelog.\n")
  }, SPAWNS)

  it("prints the FlowDiff with --json", () => {
    const { code, out } = fl0In(folderWithVersions().dir, "flows", "diff", "bug-fix", "17", "18", "--json")

    expect(code).toBe(0)
    expect(JSON.parse(out)).toEqual(JSON.parse(JSON.stringify(diffFlows(bugFix(17), bugFix(18)))))
  }, SPAWNS)

  it("compares with the Flow's file when b is left out, or with a file by path", () => {
    const { dir } = folderWithVersions()
    writeFileSync(join(dir, "copy.json"), JSON.stringify(bugFix(17)))
    const current = fl0In(dir, "flows", "diff", "bug-fix", "17")
    const byPath = fl0In(dir, "flows", "diff", "bug-fix", "copy.json", "17")

    expect(current.code).toBe(0)
    expect(current.out.split("\n")[0]).toMatch(/^bug-fix v17 \(\w{6}\) → v18 \(\w{6}, its file\)$/)
    expect(byPath.code).toBe(0)
    expect(byPath.out).toMatch(/^bug-fix copy\.json v17 \(\w{6}\) → v17 \(\w{6}\)\nno changes\n$/)
  }, SPAWNS)

  it("lists the notes, with a changed note's text diff, between two versions that differ only in notes", () => {
    const { dir } = folderWithVersions()
    const note = { id: "loop", x: 0, y: 0, width: 400, height: 200, text: "Loops at most 3 times." }
    writeFileSync(join(dir, "a.json"), JSON.stringify({ ...bugFix(17), notes: [note, { ...note, id: "old", text: "Gone soon." }] }))
    writeFileSync(join(dir, "b.json"), JSON.stringify({ ...bugFix(17), notes: [{ ...note, text: "Loops at most 5 times." }, { ...note, id: "new", text: "Why." }] }))
    const { code, out } = fl0In(dir, "flows", "diff", "bug-fix", "a.json", "b.json")

    expect(code).toBe(0)
    expect(out).not.toContain("no changes")
    expect(out).toContain("Notes   + note new: Why.\n")
    expect(out).toContain("        − note old: Gone soon.\n")
    expect(out).toContain("        ~ note loop\n")
    expect(out).toContain("-Loops at most 3 times.\n")
    expect(out).toContain("+Loops at most 5 times.\n")
  }, SPAWNS)

  it("exits 1 for a version that isn't in the history", () => {
    const { code, out } = fl0In(folderWithVersions().dir, "flows", "diff", "bug-fix", "16", "18")

    expect(code).toBe(1)
    expect(out.trim()).toBe("bug-fix has no version 16")
  }, SPAWNS)

  it("still lists the Flows without a subcommand, or the files named", () => {
    const { dir } = folderWithVersions()
    const all = fl0In(dir, "flows")
    const named = fl0In(dir, "flows", join(".fl0", "flows", "bug-fix.json"))

    expect([all.code, named.code]).toEqual([0, 0])
    expect(all.out).toContain("bug-fix")
    expect(named.out).toBe(all.out)
  }, SPAWNS)
})

describe("fl0 flows history", () => {
  // v17, v18 with two graphs, v19 back on v17's graph, and Runs on v18 and on v2–v3, which have no stored graph.
  const folderWithHistory = () => {
    const folder = newFolder()
    const versions = new FlowVersions(openDb(join(folder.dir, ".fl0/fl0.sqlite")))
    versions.see(bugFix(17), { source: "canvas", by: "dev" })
    versions.see(bugFix(18), { source: "canvas", by: "dev", parentVersion: 17 })
    versions.see({ ...bugFix(18), name: "Bug fix, renamed" }, { source: "file" })
    versions.see({ ...bugFix(17), version: 19 }, { source: "canvas", by: "dev", parentVersion: 18, note: "Back to the old review" })
    writeFileSync(join(folder.dir, ".fl0", "flows", "bug-fix.json"), JSON.stringify({ ...bugFix(17), version: 19 }))
    for (const [runId, flowVersion, status] of [["run-1", 18, "succeeded"], ["run-2", 18, "failed"], ["run-3", 2, "failed"], ["run-4", 3, "succeeded"]] as const) {
      folder.log.append({ kind: "run.started", runId, flowId: "bug-fix", flowVersion, trigger: {} })
      folder.log.append({ kind: "run.finished", runId, status })
    }
    folder.log.append({ kind: "run.started", runId: "other", flowId: "other", flowVersion: 1, trigger: {} })

    return folder
  }

  it("prints the versions newest first, marking a repeated graph, a version with two and Runs with no stored graph", () => {
    const { code, out } = fl0In(folderWithHistory().dir, "flows", "history", "bug-fix")
    const lines = out.trimEnd().split("\n")

    expect(code).toBe(0)
    expect(lines[0]).toMatch(/^ver +hash +from +source +when +by +runs +✓ +note$/)
    expect(lines.slice(1, 4).map(l => l.split(/ +/)[0])).toEqual(["v19", "v18", "v17"])
    expect(lines[1]).toMatch(/ ≡ v17 Back to the old review$/)
    expect(lines[2]).toMatch(/ 2 +1\/2 +⚠ 2 graphs: \w{6}, \w{6}$/)
    expect(lines.at(-1)).toBe("⚠ 2 Runs on v2–v3 have no stored graph: fl0 flows history bug-fix --from-git")
  }, 30_000)

  it("prints the rows as JSON with --json", () => {
    const { code, out } = fl0In(folderWithHistory().dir, "flows", "history", "bug-fix", "--json")

    expect(code).toBe(0)
    expect(JSON.parse(out).map((r: { version: number; runs: number; sameAs: number | null }) => [r.version, r.runs, r.sameAs])).toEqual([[19, 0, 17], [18, 2, null], [17, 0, null]])
  }, 30_000)

  it("exits 1 for a Flow with no history and no file", () => {
    const { code, out } = fl0In(folderWithHistory().dir, "flows", "history", "nothing")

    expect(code).toBe(1)
    expect(out.trim()).toBe("no Flow nothing in the folder or its history")
  }, 30_000)

  it("exits 1 with --from-git in a folder that isn't a git repo", () => {
    const { dir } = folderWithHistory()
    const { code, out } = fl0In(dir, "flows", "history", "bug-fix", "--from-git")

    expect(code).toBe(1)
    expect(out.trim()).toBe(`${dir} is not a git repo`)
  }, 30_000)

  // A second import is covered in git-history.test.ts; the CLI is spawned twice here to keep the test well inside its timeout.
  it("imports the Flow's commits with --from-git and lists them", () => {
    const { dir } = folderWithHistory()
    const git = (...args: string[]) => spawnSync("git", ["-C", dir, ...args], { env: { PATH: process.env.PATH!, GIT_CONFIG_GLOBAL: "/dev/null" } })
    git("init", "-q")
    git("-c", "user.name=Dev", "-c", "user.email=dev@example.com", "commit", "-q", "--allow-empty", "-m", "Start")
    git("add", join(".fl0", "flows", "bug-fix.json"))
    git("-c", "user.name=Dev", "-c", "user.email=dev@example.com", "commit", "-q", "-m", "Add bug-fix")
    writeFileSync(join(dir, ".fl0", "flows", "bug-fix.json"), JSON.stringify({ ...bugFix(18), version: 20 }))
    git("-c", "user.name=Dev", "-c", "user.email=dev@example.com", "commit", "-q", "-am", "Give up on the review loop (#9)")

    const first = fl0In(dir, "flows", "history", "bug-fix", "--from-git")
    const table = fl0In(dir, "flows", "history", "bug-fix")

    expect([first.code, first.out.trim()]).toEqual([0, "imported 1 version (1 already known)"])
    expect(table.out.split("\n")[1]).toMatch(/^v20 +\w{6} +v19 +git +just now +\w{7} \(#9\) +0 +— +≡ v18 Give up on the review loop$/)
  }, 60_000)
})

describe("fl0 flows restore", () => {
  // v17 (v18 on a smaller budget) and v18 in the history, and v18 as the Flow's file.
  const v17 = Flow.parse({ ...bugFix(18), version: 17, policy: { budgetUsd: 10 } })
  const folderWithVersions = () => {
    const folder = newFolder()
    const versions = new FlowVersions(openDb(join(folder.dir, ".fl0/fl0.sqlite")))
    versions.see(v17, { source: "canvas" })
    versions.see(bugFix(18), { source: "canvas" })
    writeFileSync(join(folder.dir, ".fl0", "flows", "bug-fix.json"), JSON.stringify(bugFix(18)))

    return folder
  }
  const fileOf = (dir: string) => join(dir, ".fl0", "flows", "bug-fix.json")

  it("writes the old version's graph as the next version, records it as a restore, and prints it", () => {
    const { dir } = folderWithVersions()
    const { code, out } = fl0In(dir, "flows", "restore", "bug-fix", "17")
    const written = Flow.parse(JSON.parse(readFileSync(fileOf(dir), "utf8")))

    expect([code, out.trim()]).toEqual([0, "restored bug-fix v17 as v19"])
    expect(written).toEqual({ ...v17, version: 19 })
    expect(new FlowVersions(openDb(join(dir, ".fl0/fl0.sqlite"))).get("bug-fix", 19)).toMatchObject({ source: "restore", parentVersion: 17 })
  }, 30_000)

  it("refuses when the file holds a graph nobody recorded, names the re-read, and leaves the file alone", () => {
    const { dir } = folderWithVersions()
    const edited = JSON.stringify({ ...bugFix(18), name: "Edited by hand" })
    writeFileSync(fileOf(dir), edited)
    const refused = fl0In(dir, "flows", "restore", "bug-fix", "17")

    expect(refused.code).toBe(1)
    expect(refused.out.trim()).toBe("bug-fix.json holds a graph that isn't in the history, so restoring would lose it: run fl0 flows history bug-fix to record it, then restore again")
    expect(readFileSync(fileOf(dir), "utf8")).toBe(edited)

    expect(fl0In(dir, "flows", "history", "bug-fix").code).toBe(0)
    expect(fl0In(dir, "flows", "restore", "bug-fix", "17").out.trim()).toBe("restored bug-fix v17 as v19")
  }, 60_000)

  it("exits 1 for a version that isn't in the history", () => {
    const { code, out } = fl0In(folderWithVersions().dir, "flows", "restore", "bug-fix", "3")

    expect([code, out.trim()]).toEqual([1, "bug-fix has no version 3"])
  }, 30_000)
})

// Reading a Flow records it only where fl0 already keeps a database open (ADR 0018); validate stays read-only.
describe("fl0 validate", () => {
  it("opens no database", { timeout: SPAWNS }, () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-cli-"))
    mkdirSync(join(dir, "home"))
    mkdirSync(join(dir, ".fl0", "flows"), { recursive: true })
    writeFileSync(join(dir, "fl0.yaml"), "")
    writeFileSync(join(dir, ".fl0", "flows", "bug-fix.json"), JSON.stringify({
      id: "bug-fix", name: "Bug fix", version: 1, policy: { budgetUsd: 1 },
      nodes: [{ type: "trigger", id: "start", label: "Go", source: "manual", x: 0, y: 0 }, { type: "end", id: "done", label: "Done", x: 0, y: 0 }],
      edges: [{ id: "s-d", from: { node: "start", port: "out" }, to: { node: "done", port: "in" } }],
    }))

    const { code, out } = fl0In(dir, "validate")

    expect(code, out).toBe(0)
    expect(existsSync(join(dir, ".fl0", "fl0.sqlite"))).toBe(false)
    expect(readdirSync(join(dir, ".fl0")).filter(f => /sqlite|\.db/.test(f))).toEqual([])
  })
})
