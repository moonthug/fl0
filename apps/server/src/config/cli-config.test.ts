import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { describe, expect, it } from "vitest"

const server = resolve(import.meta.dirname, "../..")

// The CLI as a user starts it in dir, with an explicit env so nothing from this machine's shell reaches it.
function fl0(dir: string, args: string[], env: Record<string, string> = {}) {
  const home = join(dir, "home")
  mkdirSync(home, { recursive: true })
  const result = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", ...args], {
    cwd: server,
    env: { PATH: process.env.PATH!, HOME: home, FL0_CWD: dir, ...env },
    encoding: "utf8",
  })

  return { code: result.status, out: `${result.stdout}${result.stderr}` }
}

function folder(yaml: string, dotenv?: string) {
  const dir = mkdtempSync(join(tmpdir(), "fl0-cli-config-"))
  writeFileSync(join(dir, "fl0.yaml"), yaml)
  if (dotenv !== undefined) {
    mkdirSync(join(dir, ".fl0"), { recursive: true })
    writeFileSync(join(dir, ".fl0/.env"), dotenv)
  }

  return dir
}

describe("every fl0 command reads the folder's fl0.yaml", () => {
  it("keeps Runs where db says, unless FL0_DB says otherwise", () => {
    const dir = folder("db: data/runs.sqlite\n")
    mkdirSync(join(dir, "data"))

    expect(fl0(dir, ["runs"]).code).toBe(0)
    expect(existsSync(join(dir, "data/runs.sqlite"))).toBe(true)

    const other = join(dir, "other.sqlite")
    expect(fl0(dir, ["runs"], { FL0_DB: other }).code).toBe(0)
    expect(existsSync(other)).toBe(true)
  }, 30_000)

  it("keeps a new folder's .fl0/.env and database out of git, before fl0 up has ever run there", () => {
    const dir = folder("db: .fl0/fl0.sqlite\n", "FL0_ITSAPLAN_TOKEN=not-for-git\n")
    const env = { PATH: process.env.PATH!, HOME: join(dir, "home") }
    execFileSync("git", ["init", "-q"], { cwd: dir, env })

    expect(fl0(dir, ["runs"]).code).toBe(0)
    expect(existsSync(join(dir, ".fl0/fl0.sqlite"))).toBe(true)
    const untracked = execFileSync("git", ["ls-files", "--others", "--exclude-standard"], { cwd: dir, env, encoding: "utf8" }).trim().split("\n")
    expect(untracked.filter(f => !f.startsWith("home/"))).toEqual([".fl0/.gitignore", "fl0.yaml"])
  }, 30_000)

  it("stops with exit 1 and names the key when fl0.yaml is wrong", () => {
    const { code, out } = fl0(folder("claude:\n  confgDir: ~/.claude-team\n"), ["validate"])

    expect(code).toBe(1)
    expect(out.trim()).toBe("fl0.yaml: claude.confgDir: unknown key; expected one of configDir")
  }, 30_000)

  it("loads .fl0/.env, and fl0 config masks what came from it", () => {
    const { code, out } = fl0(folder("claude:\n  configDir: ~/.claude-team\n", "FL0_ITSAPLAN_TOKEN=not-for-printing\n"), ["config"])

    expect(code).toBe(0)
    expect(out).toMatch(/FL0_ITSAPLAN_TOKEN\s+\*\*\*\*\s+\.env/)
    expect(out).toMatch(/CLAUDE_CONFIG_DIR\s+\S+\/home\/\.claude-team\s+fl0\.yaml claude\.configDir/)
    expect(out).not.toContain("not-for-printing")
  }, 30_000)
})
