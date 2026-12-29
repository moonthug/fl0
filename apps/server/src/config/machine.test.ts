import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { Fl0Config } from "./config.ts"
import { ConfigError } from "./errors.ts"
import { machineText } from "./machine.ts"

// A folder with a fl0.yaml, on a machine whose ~/.fl0/machine.yaml has the given text.
function folder(machine: string, yaml = "") {
  const home = mkdtempSync(join(tmpdir(), "fl0-machine-"))
  const dir = join(home, "widgets")
  mkdirSync(dir)
  mkdirSync(join(home, ".fl0"))
  writeFileSync(join(home, ".fl0/machine.yaml"), machine)
  writeFileSync(join(dir, "fl0.yaml"), yaml)
  const app = (env: NodeJS.ProcessEnv = {}) =>
    Fl0Config.load({ cwd: dir, env, home }).settings.filter(s => s.name.startsWith("FL0_GITHUB_APP")).map(s => [s.name, s.value, s.source])

  return { home, app }
}

const APP = machineText({ id: "123456", keyFile: "~/keys/app.pem" })

describe("the machine's GitHub App", () => {
  it("is used by a folder that sets none, its key's path in full", () => {
    const { home, app } = folder(APP, "adapters: { github: { repo: acme/widgets } }\n")

    expect(app()).toEqual([["FL0_GITHUB_APP_ID", "123456", "machine.yaml"], ["FL0_GITHUB_APP_KEY", join(home, "keys/app.pem"), "machine.yaml"]])
  })

  it("is left out whole when fl0.yaml or the environment sets either half", () => {
    expect(folder(APP, "adapters: { github: { app: { id: 7 } } }\n").app()).toEqual([["FL0_GITHUB_APP_ID", "7", "fl0.yaml"]])
    expect(folder(APP).app({ FL0_GITHUB_APP_KEY: "/other.pem" })).toEqual([])
  })

  it("stays out when a variable is set but blank, as in fl0's own tests", () => {
    expect(folder(APP).app({ FL0_GITHUB_APP_ID: "" })).toEqual([])
  })

  it("is refused by name when the file is wrong", () => {
    const { app } = folder("github: { app: { id: 1 } }\n")

    expect(() => app()).toThrow(ConfigError)
    expect(() => app()).toThrow(/machine\.yaml: expected github\.app/)
  })
})
