import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { FLOW_FORMAT, MIGRATIONS, migrateFlow, readCommand } from "./migrations.ts"
import { commandOf, scriptArgv } from "./script-argv.ts"
import { Flow, ScriptNode } from "./schema.ts"
import { validateFlow } from "./validate.ts"

// The argv with each value numbered by first use, as the engine would see after renumbering.
function canonical(argv: string[]): string[] {
  if (argv[1] === "--input-type=module-typescript") {
    const [program, ...rest] = canonical([argv[0]!, ...argv.slice(2)])
    return [program!, argv[1], ...rest]
  }
  const [program, flag, script, ...rest] = argv
  if (!script || (flag !== "-c" && flag !== "-e")) return argv
  const node = flag === "-e"
  const values = node ? rest : rest.slice(1)
  const pattern = node ? /process\.argv\[(\d)\]/g : /\$\{?(\d)\}?/g
  const order: number[] = []
  const renamed = script.replace(pattern, (m, d: string) => {
    const n = Number(d)
    if (n === 0) return m
    if (!order.includes(n)) order.push(n)
    const to = order.indexOf(n) + 1

    return m.replace(d, String(to))
  })

  return [program!, flag, renamed, ...(node ? [] : rest.slice(0, 1)), ...order.map(n => values[n - 1]!)]
}

const shellOf = (cmd: string[]) => {
  const read = readCommand(cmd)
  return read && scriptArgv(read.shell, read.script)
}

describe("readCommand", () => {
  it.each([
    ["sh with \"$1\"", ["sh", "-c", 'git push origin "$1"', "sh", "{{run.branch}}"], { shell: "sh", script: "git push origin {{run.branch}}" }],
    ["values used out of order", ["sh", "-c", 'git -c user.name="$2" commit -m "$1"', "sh", "{{a}}", "{{b}}"], { shell: "sh", script: "git -c user.name={{b}} commit -m {{a}}" }],
    ["a $n inside a longer double-quoted string", ["bash", "-c", `echo "no model for score '$1'"`, "bash", "{{a}}"], { shell: "bash", script: `echo "no model for score '{{a}}'"` }],
    ["a script with no values", ["sh", "-c", "pnpm test && pnpm lint"], { shell: "sh", script: "pnpm test && pnpm lint" }],
    ["ts with process.argv[n]", ["node", "--input-type=module-typescript", "-e", "const n: number = Number(process.argv[1]); console.log(n + 1)", "{{a}}"], { shell: "ts", script: "const n: number = Number({{a}}); console.log(n + 1)" }],
    ["node with process.argv[n]", ["node", "-e", "console.log('recalled', process.argv[1])", "{{nodes.a.output}}"], { shell: "node", script: "console.log('recalled', {{nodes.a.output}})" }],
  ])("reads %s, and the result runs the same argv", (_, cmd, expected) => {
    expect(readCommand(cmd)).toEqual(expected)
    expect(canonical(shellOf(cmd)!)).toEqual(canonical(cmd))
  })

  it.each([
    ["a value that isn't a single ref", ["sh", "-c", 'echo "$1"', "sh", "x-{{a}}"]],
    ["a literal value", ["sh", "-c", 'echo "$1"', "sh", "main"]],
    ["$1 in single quotes", ["sh", "-c", "echo '$1'", "sh", "{{a}}"]],
    ["a bare $1, which splits where \"$1\" doesn't", ["bash", "-c", "echo $1", "bash", "{{a}}"]],
    ["$10", ["sh", "-c", 'echo "$10"', "sh", ...Array.from({ length: 10 }, (_, i) => `{{v${i}}}`)]],
    ["$@", ["sh", "-c", 'echo "$@"', "sh", "{{a}}"]],
    ["shift", ["sh", "-c", 'shift; echo "$1"', "sh", "{{a}}"]],
    ["a flag other than -c", ["sh", "-lc", 'echo "$1"', "sh", "{{a}}"]],
    ["a $0 other than the shell", ["sh", "-c", 'echo "$1"', "name", "{{a}}"]],
    ["a value never used", ["sh", "-c", 'echo "$1"', "sh", "{{a}}", "{{b}}"]],
    ["a $n with no value", ["sh", "-c", 'echo "$2"', "sh", "{{a}}"]],
    ["a program with no shell", ["pnpm", "test"]],
    ["a {{ already in the script", ["sh", "-c", "echo {{a}}"]],
    ["node reading process.argv another way", ["node", "-e", "console.log(process.argv.slice(1))", "{{a}}"]],
    ["the same ref passed twice", ["sh", "-c", 'echo "$1" "$2"', "sh", "{{a}}", "{{a}}"]],
  ])("leaves %s as cmd", (_, cmd) => {
    expect(readCommand(cmd)).toBeNull()
  })
})

const at = { x: 0, y: 0 }
const before = (nodes: Record<string, unknown>[]) => ({
  id: "f", name: "F", version: 1, format: FLOW_FORMAT - 1, policy: { budgetUsd: 1 },
  nodes: [{ id: "start", type: "trigger", label: "Go", source: "manual", ...at }, ...nodes],
  edges: [],
})

describe("the shell and script migration", () => {
  it("is the latest", () => {
    expect(FLOW_FORMAT).toBe(MIGRATIONS.length + 1)
    expect(FLOW_FORMAT).toBeGreaterThanOrEqual(3)
  })

  it("turns a readable cmd into shell and script, in cmd's place, and leaves the rest", () => {
    const migrated = migrateFlow(before([
      { id: "push", type: "script", label: "Push", cmd: ["sh", "-c", 'git push origin "$1"', "sh", "{{run.branch}}"], timeoutSec: 60, ...at },
      { id: "test", type: "gate", label: "Test", cmd: ["pnpm", "test"], ...at },
    ]))
    const nodes = (migrated as { flow: { nodes: Record<string, unknown>[] } }).flow.nodes
    expect(Object.keys(nodes[1]!)).toEqual(["id", "type", "label", "shell", "script", "timeoutSec", "x", "y"])
    expect(nodes[1]).toMatchObject({ shell: "sh", script: "git push origin {{run.branch}}" })
    expect(nodes[2]).toMatchObject({ cmd: ["pnpm", "test"] })
    const parsed = Flow.safeParse(migrated.ok && migrated.flow)
    expect(parsed.error).toBeUndefined()
  })

  it("keeps a ts cmd as cmd, as it shipped before ts was a shell", () => {
    const cmd = ["node", "--input-type=module-typescript", "-e", "console.log(process.argv[1])", "{{a}}"]
    const migrated = migrateFlow(before([{ id: "ts", type: "script", label: "TS", cmd, ...at }]))
    expect((migrated as { flow: { nodes: Record<string, unknown>[] } }).flow.nodes[1]).toMatchObject({ cmd })
  })
})

// Every Flow fl0 ships, and those self-improvement builds, still loads and runs the argv it ran before.
describe("fl0's own Flows", () => {
  const root = join(import.meta.dirname, "../../..")
  const files = [
    ...readdirSync(join(root, "flows")).filter(f => f.endsWith(".json")).map(f => join(root, "flows", f)),
    join(root, "apps/server/src/self-improvement/measure.json"),
  ]

  it.each(files.map(f => [f.slice(root.length + 1), f]))("%s loads, and each command runs as before", (_, file) => {
    const raw = JSON.parse(readFileSync(file, "utf8"))
    const result = validateFlow(raw)
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true })
    const migrated = (migrateFlow(raw) as { flow: { nodes: Record<string, unknown>[] } }).flow
    for (const node of migrated.nodes) {
      if (node.type !== "script" && node.type !== "gate") continue
      const old = (raw.nodes as Record<string, unknown>[]).find(n => n.id === node.id)!
      const was = old.cmd ? (old.cmd as string[]) : commandOf(old)
      expect(canonical(commandOf(node)), String(node.id)).toEqual(canonical(was))
    }
  })
})

describe("a script or gate node's command", () => {
  const node = { id: "s", type: "script", label: "S", x: 0, y: 0 }

  it("takes shell and script, or cmd", () => {
    expect(ScriptNode.safeParse({ ...node, shell: "bash", script: "echo hi" }).success).toBe(true)
    expect(ScriptNode.safeParse({ ...node, cmd: ["make"] }).success).toBe(true)
  })

  it("refuses both, neither, or half of shell and script", () => {
    const issue = (input: object) => ScriptNode.safeParse({ ...node, ...input }).error?.issues[0]?.message
    expect(issue({ shell: "sh", script: "x", cmd: ["make"] })).toMatch(/both shell\/script and cmd/)
    expect(issue({})).toMatch(/needs shell and script, or cmd/)
    expect(issue({ shell: "sh" })).toMatch(/needs shell and script, or cmd/)
    expect(issue({ shell: "zsh", script: "x" })).toBeDefined()
  })
})
