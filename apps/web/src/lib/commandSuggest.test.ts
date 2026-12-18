import { describe, expect, it } from "vitest"
import { commandSuggest, ENV, PROGRAMS, shellRoles } from "./commandSuggest.ts"

// The commit node of fl0-ticket-to-pr: sh -c script, then $0 and four values.
const commit = ["sh", "-c", "git commit -m \"$1\"", "publish", "{{trigger.issue.key}}", "", "{{nodes.committer.output.email}}"]

const labels = (items: string[], index: number, before: string, explicit = false) => commandSuggest(items, index, before, explicit)?.options.map(o => o.label)

describe("shellRoles", () => {
  it("finds the script after -c, and numbers the arguments after it from $0", () => {
    const roles = shellRoles(commit)!
    expect(roles.script).toBe(2)
    expect([3, 4, 5, 6].map(roles.positional)).toEqual([0, 1, 2, 3])
    expect(roles.positional(1)).toBeUndefined()
  })

  it.each([[["bash", "-e", "-c", "x"]], [["/bin/sh", "-ec", "x"]], [["zsh", "-c", "x"]]])("reads %j as a shell script", items => {
    expect(shellRoles(items)?.script).toBe(items.length - 1)
  })

  it.each([[["pnpm", "test"]], [["sh", "script.sh", "-c"]], [["sh"]], [["node", "-c", "x"]]])("finds no script in %j", items => {
    expect(shellRoles(items)).toBeUndefined()
  })
})

describe("commandSuggest", () => {
  it("offers the programs this repo's Flows use in the first box", () => {
    expect(labels(commit, 0, "", true)).toEqual(PROGRAMS.map(p => p.label))
    expect(labels(commit, 0, "pn")).toEqual(["sh", "pnpm", "git", "gh", "node"])
    expect(commandSuggest(commit, 0, "pn", false)!.from).toBe(0)
    expect(labels(commit, 0, "")).toBeUndefined()
    expect(labels(commit, 0, "./run")).toBeUndefined()
  })

  it("offers $1…$n with each one's text, then the environment, after a $ in the script", () => {
    const found = commandSuggest(commit, 2, "git commit -m \"$", false)!
    expect(found.from).toBe(15)
    expect(found.options.slice(0, 3)).toEqual([
      { label: "$1", detail: "{{trigger.issue.key}}", info: "Argument 4 of the command, passed to the script as $1: {{trigger.issue.key}}" },
      { label: "$2", detail: "(empty)", info: "Argument 5 of the command, passed to the script as $2: (empty)" },
      { label: "$3", detail: "{{nodes.committer.output.email}}", info: "Argument 6 of the command, passed to the script as $3: {{nodes.committer.output.email}}" },
    ])
    expect(found.options.slice(3).map(o => o.label)).toEqual(ENV.map(e => `$${e.label}`))
  })

  it("cuts a long argument short in the list, and gives it whole in the side panel", () => {
    const long = `{{trigger.issue.key}} {{trigger.issue.title}}`
    const [one] = commandSuggest(["sh", "-c", "", "x", long], 2, "$", false)!.options

    expect(one!.detail).toBe("{{trigger.issue.key}} {{trigger…")
    expect(one!.info).toContain(long)
  })

  it("keeps the braces of ${…}", () => {
    expect(labels(commit, 2, "echo ${")?.slice(0, 1)).toEqual(["${1}"])
    expect(commandSuggest(commit, 2, "echo ${", false)!.from).toBe(5)
  })

  it("offers the variables when asked, without a $", () => {
    expect(labels(commit, 2, "echo ", true)).toContain("$FL0_RUN_ID")
    expect(labels(commit, 2, "echo ")).toBeUndefined()
  })

  it("offers nothing in arguments that aren't a script, or inside a {{", () => {
    expect(labels(commit, 4, "$", true)).toBeUndefined()
    expect(labels(["pnpm", "test"], 1, "$", true)).toBeUndefined()
    expect(labels(commit, 2, "echo {{run.$", true)).toBeUndefined()
  })
})
