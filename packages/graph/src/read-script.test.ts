import { describe, expect, it } from "vitest"
import { readScript } from "./read-script.ts"
import { scriptArgv } from "./script-argv.ts"

describe("readScript", () => {
  it.each([
    ["ts with process.argv[n] after --", ["node", "--input-type=module-typescript", "-e", "const n: number = Number(process.argv[1]); console.log(n + 1)", "--", "{{a}}"], { shell: "ts", script: "const n: number = Number({{a}}); console.log(n + 1)" }],
    ["ts with no values", ["node", "--input-type=module-typescript", "-e", "console.log(1)"], { shell: "ts", script: "console.log(1)" }],
    ["ts reading process.argv another way beside a ref", ["node", "--input-type=module-typescript", "-e", "console.log(process.argv.length, process.argv[1])", "--", "{{run.branch}}"], { shell: "ts", script: "console.log(process.argv.length, {{run.branch}})" }],
    ["node reading process.argv another way beside a ref", ["node", "-e", "console.log(process.argv.slice(2), process.argv[1])", "{{a}}"], { shell: "node", script: "console.log(process.argv.slice(2), {{a}})" }],
    ["sh, as readCommand does", ["sh", "-c", 'git push origin "$1"', "sh", "{{run.branch}}"], { shell: "sh", script: "git push origin {{run.branch}}" }],
    ["node, as readCommand does", ["node", "-e", "console.log(process.argv[1])", "{{a}}"], { shell: "node", script: "console.log({{a}})" }],
  ])("reads %s, and the result runs the same argv", (_, cmd, expected) => {
    expect(readScript(cmd)).toEqual(expected)
    expect(scriptArgv(expected.shell as "ts", expected.script)).toEqual(cmd)
  })

  it.each([
    ["ts values without --, which node would read as its own options", ["node", "--input-type=module-typescript", "-e", "console.log(process.argv[1])", "{{a}}"]],
    ["ts with -- but no values", ["node", "--input-type=module-typescript", "-e", "console.log(1)", "--"]],
    ["a program with no shell", ["pnpm", "test"]],
    ["ts with a literal value", ["node", "--input-type=module-typescript", "-e", "console.log(process.argv[1])", "--", "main"]],
    ["ts with a value it never reads", ["node", "--input-type=module-typescript", "-e", "console.log(process.argv.length)", "--", "{{a}}"]],
  ])("leaves %s as a program", (_, cmd) => {
    expect(readScript(cmd)).toBeNull()
  })
})
