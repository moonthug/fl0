import { describe, expect, it } from "vitest"
import { commandOf, scriptArgv, shellQuoting } from "./script-argv.ts"
import { renderTemplate } from "./templates.ts"

describe("scriptArgv", () => {
  it("passes each {{…}} to sh as its own argument, read as \"$n\"", () => {
    expect(scriptArgv("sh", "git push origin {{run.branch}}")).toEqual(["sh", "-c", 'git push origin "$1"', "sh", "{{run.branch}}"])
  })

  it("does the same for bash, with bash as $0", () => {
    expect(scriptArgv("bash", "echo {{a}} {{b}}")).toEqual(["bash", "-c", 'echo "$1" "$2"', "bash", "{{a}}", "{{b}}"])
  })

  it("reads a value as process.argv[n] in node", () => {
    expect(scriptArgv("node", "console.log({{trigger.title}})")).toEqual(["node", "-e", "console.log(process.argv[1])", "{{trigger.title}}"])
  })

  it("runs ts through node with its types stripped, as an ES module, reading values as process.argv[n] after --", () => {
    expect(scriptArgv("ts", "const n: number = Number({{a}}); console.log(n + 1)")).toEqual(["node", "--input-type=module-typescript", "-e", "const n: number = Number(process.argv[1]); console.log(n + 1)", "--", "{{a}}"])
    expect(scriptArgv("ts", "console.log(1)")).toEqual(["node", "--input-type=module-typescript", "-e", "console.log(1)"])
  })

  it("makes a repeated ref one argument", () => {
    expect(scriptArgv("sh", "echo {{a}} {{ b }} {{ a }}")).toEqual(["sh", "-c", 'echo "$1" "$2" "$1"', "sh", "{{a}}", "{{ b }}"])
  })

  it("runs a script with no refs as it is", () => {
    expect(scriptArgv("sh", "pnpm test && pnpm lint")).toEqual(["sh", "-c", "pnpm test && pnpm lint"])
  })

  it("keeps the quoting a value sits in", () => {
    expect(scriptArgv("sh", 'echo "hi {{a}}!" "{{a}}x"')[2]).toBe('echo "hi $1!" "${1}x"')
    expect(scriptArgv("sh", "echo 'hi {{a}}'")[2]).toBe("echo 'hi '\"$1\"''")
    expect(scriptArgv("sh", 'n=$(printf %s {{a}})')[2]).toBe('n=$(printf %s "$1")')
    expect(scriptArgv("sh", '"$(printf %s {{a}})"')[2]).toBe('"$(printf %s "$1")"')
  })

  it("never puts a value with shell characters in the script text", () => {
    const evil = `$(rm -rf ~); echo 'x' "y" \`id\``
    const argv = scriptArgv("sh", "echo {{trigger.title}}").map(part => renderTemplate(part, { trigger: { title: evil } }))
    expect(argv[2]).toBe('echo "$1"')
    expect(argv[4]).toBe(evil)
    const node = scriptArgv("node", "console.log({{trigger.title}})").map(part => renderTemplate(part, { trigger: { title: evil } }))
    expect(node[2]).not.toContain("rm")
    expect(node[3]).toBe(evil)
    const ts = scriptArgv("ts", "console.log({{trigger.title}})").map(part => renderTemplate(part, { trigger: { title: evil } }))
    expect(ts[3]).not.toContain("rm")
    expect(ts[5]).toBe(evil)
  })
})

describe("shellQuoting", () => {
  it("says which quotes each position sits in", () => {
    const text = `a 'b' "c $(d "e") f"`
    const q = shellQuoting(text)
    expect(q[text.indexOf("a")]).toBe("none")
    expect(q[text.indexOf("b")]).toBe("single")
    expect(q[text.indexOf("c")]).toBe("double")
    expect(q[text.indexOf("d")]).toBe("none")
    expect(q[text.indexOf("e")]).toBe("double")
    expect(q[text.indexOf("f")]).toBe("double")
  })
})

describe("commandOf", () => {
  it("runs cmd as it is, or the script through its shell", () => {
    expect(commandOf({ cmd: ["make", "test"] })).toEqual(["make", "test"])
    expect(commandOf({ shell: "sh", script: "echo {{a}}" })).toEqual(["sh", "-c", 'echo "$1"', "sh", "{{a}}"])
  })
})
