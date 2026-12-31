import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { ConfigError, Fl0Config, parseDotenv } from "./index.ts"

const home = "/home/someone"

// A folder with the given fl0.yaml and .fl0/.env; each is left out when undefined.
function folder({ yaml, dotenv }: { yaml?: string; dotenv?: string }) {
  const dir = mkdtempSync(join(tmpdir(), "fl0-config-"))
  if (yaml !== undefined) writeFileSync(join(dir, "fl0.yaml"), yaml)
  if (dotenv !== undefined) {
    mkdirSync(join(dir, ".fl0"))
    writeFileSync(join(dir, ".fl0/.env"), dotenv)
  }

  return dir
}

const load = (cwd: string, env: NodeJS.ProcessEnv = {}) => Fl0Config.load({ cwd, env, home })
const value = (config: Fl0Config, name: string) => config.settings.find(s => s.name === name)

describe("fl0.yaml", () => {
  it("is found from anywhere inside its folder, and its paths are the folder's", () => {
    const dir = folder({ yaml: "claude:\n  configDir: ~/.claude-team\ndb: data/runs.sqlite\n" })
    mkdirSync(join(dir, "src/lib"), { recursive: true })
    const config = load(join(dir, "src/lib"))

    expect(config.folder).toBe(dir)
    expect(value(config, "CLAUDE_CONFIG_DIR")).toEqual({ name: "CLAUDE_CONFIG_DIR", value: `${home}/.claude-team`, source: "fl0.yaml", key: "claude.configDir" })
    expect(value(config, "FL0_DB")?.value).toBe(join(dir, "data/runs.sqlite"))
    expect(value(config, "FL0_REPO")?.value).toBe(dir)
  })

  it("defaults the database, Flows and worktrees into the folder's .fl0, and leaves the Claude folder to Claude Code", () => {
    const dir = folder({ yaml: "" })
    const config = load(dir)

    expect(value(config, "FL0_DB")).toEqual({ name: "FL0_DB", value: join(dir, ".fl0/fl0.sqlite"), source: "default" })
    expect(value(config, "FL0_FLOWS")?.value).toBe(join(dir, ".fl0/flows"))
    expect(value(config, "FL0_WORKTREES")?.value).toBe(join(dir, ".fl0/worktrees"))
    expect(value(config, "CLAUDE_CONFIG_DIR")).toBeUndefined()
  })

  it("doesn't pick an old .fl0/fl0.db, which may be stale; fl0 move-db brings its Runs over", () => {
    const dir = folder({ yaml: "", dotenv: "" })
    writeFileSync(join(dir, ".fl0/fl0.db"), "")

    expect(value(load(dir), "FL0_DB")?.value).toBe(join(dir, ".fl0/fl0.sqlite"))
  })

  it("stops looking upward at a git worktree's top, so a Run's worktree inside the folder never loads the folder's fl0", () => {
    const dir = folder({ yaml: "", dotenv: "FL0_GITHUB_TOKEN=real\n" })
    const worktree = join(dir, ".fl0/worktrees/run-1")
    mkdirSync(join(worktree, "src"), { recursive: true })
    writeFileSync(join(worktree, ".git"), "gitdir: elsewhere\n")

    expect(load(join(worktree, "src")).folder).toBeUndefined()
    expect(load(join(dir, ".fl0")).folder).toBe(dir)
  })

  it("lets an environment variable win over .fl0/.env, and .fl0/.env over fl0.yaml", () => {
    const dir = folder({ yaml: "db: from-yaml.sqlite\nflows: from-yaml\n", dotenv: "FL0_FLOWS=/from/dotenv\nFL0_ITSAPLAN_TOKEN=abc\n" })
    const config = load(dir, { FL0_DB: "/from/env.sqlite" })

    expect(value(config, "FL0_DB")).toMatchObject({ value: "/from/env.sqlite", source: "env", key: "db" })
    expect(value(config, "FL0_FLOWS")).toMatchObject({ value: "/from/dotenv", source: ".env" })
    expect(value(config, "FL0_ITSAPLAN_TOKEN")).toMatchObject({ value: "abc", source: ".env" })

    const env: NodeJS.ProcessEnv = { FL0_DB: "/from/env.sqlite" }
    config.apply(env)
    expect(env).toMatchObject({ FL0_DB: "/from/env.sqlite", FL0_FLOWS: "/from/dotenv", FL0_ITSAPLAN_TOKEN: "abc" })
  })

  it("maps each adapter's settings onto the FL0_* variables it reads today", () => {
    const dir = folder({ yaml: "adapters:\n  github: { repo: acme/widgets, app: { id: 123, keyFile: ~/keys/app.pem } }\n  rocketchat: { url: https://chat.example.com, appUrl: https://chat.example.com/app }\n" })
    const env: NodeJS.ProcessEnv = {}
    load(dir).apply(env)

    expect(env).toMatchObject({
      FL0_GITHUB_REPO: "acme/widgets",
      FL0_GITHUB_APP_ID: "123",
      FL0_GITHUB_APP_KEY: `${home}/keys/app.pem`,
      FL0_ROCKETCHAT_URL: "https://chat.example.com",
      FL0_ROCKETCHAT_APP_URL: "https://chat.example.com/app",
    })
  })

  it("stops on an unknown key or a wrong type, naming the key and what was expected", () => {
    expect(() => load(folder({ yaml: "claude:\n  confgDir: ~/.claude-team\n" }))).toThrow(new ConfigError("fl0.yaml: claude.confgDir: unknown key; expected one of configDir"))
    expect(() => load(folder({ yaml: "db: 3\n" }))).toThrow("fl0.yaml: db: expected string")
    expect(() => load(folder({ yaml: "dbs: x\n" }))).toThrow(/fl0\.yaml: dbs: unknown key; expected one of claude, chatgpt, db, flows, worktrees, adapters/)
  })

  it("names a YAML syntax error by its line and code, not by the line's text", () => {
    const run = () => load(folder({ yaml: 'db: .fl0/fl0.sqlite\nadapters:\n  itsaplan: { token: "fake-SECRET\n' }))

    expect(run).toThrow(/^fl0\.yaml line \d+: not valid YAML \([A-Z_]+\)$/)
    expect(run).not.toThrow(/fake-SECRET/)
  })

  it("is found above a nearer .fl0/.env, which then isn't read, as the launcher finds it", () => {
    const dir = folder({ yaml: "db: runs.sqlite\n" })
    mkdirSync(join(dir, "sub/.fl0"), { recursive: true })
    writeFileSync(join(dir, "sub/.fl0/.env"), "FL0_ITSAPLAN_URL=https://plan.example.com\n")
    const config = load(join(dir, "sub"))

    expect(config).toMatchObject({ folder: dir, file: join(dir, "fl0.yaml"), envFile: undefined })
    expect(value(config, "FL0_DB")?.value).toBe(join(dir, "runs.sqlite"))
    expect(value(config, "FL0_ITSAPLAN_URL")).toBeUndefined()
  })

  it("is not needed for a folder that only keeps secrets in .fl0/.env", () => {
    const dir = folder({ dotenv: "FL0_ITSAPLAN_TOKEN=abc\n" })
    const config = load(dir)

    expect(config).toMatchObject({ folder: dir, file: undefined })
    expect(config.settings).toEqual([{ name: "FL0_ITSAPLAN_TOKEN", value: "abc", source: ".env" }])
  })

  it("refuses a secret in fl0.yaml, without repeating it", () => {
    const run = () => load(folder({ yaml: "adapters:\n  itsaplan: { token: abc123 }\n" }))

    expect(run).toThrow("fl0.yaml: adapters.itsaplan.token: a secret belongs in .fl0/.env as FL0_ITSAPLAN_TOKEN, not in fl0.yaml")
    expect(run).not.toThrow(/abc123/)
  })
})

describe("fl0 config", () => {
  it("shows each value and where it came from, and masks secrets wherever they came from", () => {
    const dir = folder({ yaml: "claude: { configDir: ~/.claude-team }\n", dotenv: "FL0_ROCKETCHAT_USER_ID=bot-id\n" })
    const env: NodeJS.ProcessEnv = { FL0_GITHUB_APP_INSTALLATION: "42", FL0_ROCKETCHAT_TOKEN: "from-shell" }
    const config = load(dir, env)
    config.apply(env)
    const out = config.describe(env, {}).join("\n")

    expect(out).toMatch(new RegExp(`CLAUDE_CONFIG_DIR\\s+${home}/.claude-team\\s+fl0.yaml claude.configDir`))
    expect(out).toMatch(/FL0_DB\s+\S+fl0\.sqlite\s+default/)
    expect(out).toMatch(/FL0_ROCKETCHAT_USER_ID\s+\*\*\*\*\s+\.env/)
    expect(out).toMatch(/FL0_ROCKETCHAT_TOKEN\s+\*\*\*\*\s+env/)
    expect(out).toMatch(/FL0_GITHUB_APP_INSTALLATION\s+42\s+env/)
    expect(out).not.toMatch(/bot-id|from-shell/)
  })

  it("shows an environment variable's value only for a name known to be safe", () => {
    const env: NodeJS.ProcessEnv = { FL0_OPENAI_KEY: "fake-1", FL0_GH_PAT: "fake-2", FL0_AUTH: "fake-3", FL0_WEBHOOK_SIGNING: "fake-4", FL0_GITHUB_REPO: "acme/widgets", FL0_ROCKETCHAT_URL: "https://chat.example.com" }
    const out = load(folder({ yaml: "" }), env).describe(env, {}).join("\n")

    for (const name of ["FL0_OPENAI_KEY", "FL0_GH_PAT", "FL0_AUTH", "FL0_WEBHOOK_SIGNING"]) expect(out).toMatch(new RegExp(`${name}\\s+\\*\\*\\*\\*\\s+env`))
    expect(out).not.toMatch(/fake-/)
    expect(out).toMatch(/FL0_GITHUB_REPO\s+acme\/widgets\s+env/)
    expect(out).toMatch(/FL0_ROCKETCHAT_URL\s+https:\/\/chat\.example\.com\s+env/)
  })

  it("gives the value of every variable it masks, for the Logs page to hide, and none it shows or that is too short", () => {
    const dir = folder({ yaml: "", dotenv: "FL0_ROCKETCHAT_PASSWORD=from-dotenv-1234\nFL0_ROCKETCHAT_URL=https://chat.example.com\n" })
    const env: NodeJS.ProcessEnv = { FL0_GITHUB_REPO: "acme/widgets-long-name", FL0_AUTH: "fake-auth-value", GH_TOKEN: "fake-gh-token-value", FL0_PIN: "1234", HOME: "/home/someone-long" }
    const config = load(dir, env)
    const values = config.secretValues(env)

    expect(values).toEqual(expect.arrayContaining(["from-dotenv-1234", "https://chat.example.com", "fake-auth-value", "fake-gh-token-value"]))
    expect(values).not.toContain("acme/widgets-long-name")
    expect(values).not.toContain("1234")
    expect(values).not.toContain("/home/someone-long")
    expect(values.some(v => v.endsWith("fl0.sqlite"))).toBe(false)
  })

  it("shows ChatGPT's folder from chatgpt.configDir, and its API key masked", () => {
    const dir = folder({ yaml: "chatgpt: { configDir: ~/.codex-team }\n", dotenv: "OPENAI_API_KEY=sk-fake-key\n" })
    const config = load(dir)
    const out = config.describe({}, {}).join("\n")

    expect(value(config, "CODEX_HOME")).toEqual({ name: "CODEX_HOME", value: `${home}/.codex-team`, source: "fl0.yaml", key: "chatgpt.configDir" })
    expect(out).toMatch(new RegExp(`CODEX_HOME\\s+${home}/.codex-team\\s+fl0.yaml chatgpt.configDir`))
    expect(out).toMatch(/OPENAI_API_KEY\s+\*\*\*\*\s+\.env/)
    expect(out).not.toMatch(/sk-fake-key/)
  })

  it("shows ChatGPT as missing when neither its folder nor a key is set", () => {
    const out = load(folder({ yaml: "" })).describe({}, {}).join("\n")

    expect(out).toMatch(/OPENAI_API_KEY\s+missing\s+for ChatGPT, set chatgpt\.configDir in fl0\.yaml or OPENAI_API_KEY in \.fl0\/\.env/)
  })

  it("says Claude Code's own folder is used when nothing sets one", () => {
    const config = load(folder({ yaml: "" }))

    expect(config.claudeConfigDir({})).toBe("~/.claude (Claude Code's default)")
  })
})

describe(".fl0/.env", () => {
  it("reads NAME=value lines, with comments, export and quotes", () => {
    expect(parseDotenv('# tokens\nexport A=1\nB = "two words"\nC=\'x#y\'\nD=plain # note\n\n', ".fl0/.env")).toEqual({ A: "1", B: "two words", C: "x#y", D: "plain" })
  })

  it("drops a comment after a quoted value, and keeps the quotes off the value", () => {
    expect(parseDotenv("A='x' # note\nB=\"y z\"   # another\n", ".fl0/.env")).toEqual({ A: "x", B: "y z" })
  })

  it("names a bad line by its number, not its text", () => {
    expect(() => parseDotenv("A=1\nnot-a-secret-line\n", ".fl0/.env")).toThrow(new ConfigError(".fl0/.env line 2: expected NAME=value"))
  })
})

describe("fl0.yaml limits", () => {
  const limits = (body: string) => load(folder({ yaml: `limits:\n  ticket-to-pr:\n${body}` }))

  it("reads each Flow's budget and Node limits", () => {
    const config = limits("    budgetUsd: 40\n    nodes:\n      build: { budgetUsd: 8, maxAttempts: 5 }\n")

    expect(config.limits).toEqual({ "ticket-to-pr": { budgetUsd: 40, nodes: { build: { budgetUsd: 8, maxAttempts: 5 } } } })
    expect(load(folder({ yaml: "" })).limits).toEqual({})
  })

  it("names the dotted path of a value of the wrong kind", () => {
    expect(() => limits("    budgetUsd: lots\n")).toThrow(new ConfigError("fl0.yaml: limits.ticket-to-pr.budgetUsd: expected number"))
    expect(() => limits("    budgetUsd: 0\n")).toThrow(/^fl0\.yaml: limits\.ticket-to-pr\.budgetUsd: /)
    expect(() => limits("    budgetUsd: -5\n")).toThrow(/^fl0\.yaml: limits\.ticket-to-pr\.budgetUsd: /)
    expect(() => limits("    nodes:\n      build: { maxAttempts: 2.5 }\n")).toThrow(/^fl0\.yaml: limits\.ticket-to-pr\.nodes\.build\.maxAttempts: /)
    expect(() => limits("    nodes:\n      build: { budget: 8 }\n")).toThrow(new ConfigError("fl0.yaml: limits.ticket-to-pr.nodes.build.budget: unknown key; expected one of budgetUsd, maxAttempts"))
  })

  it("lists them for fl0 config, with fl0.yaml as their source", () => {
    const lines = limits("    budgetUsd: 40\n    nodes:\n      build: { maxAttempts: 5 }\n").describe({}, {})

    expect(lines).toContainEqual(expect.stringMatching(/^limits\.ticket-to-pr\.budgetUsd\s+40\s+fl0\.yaml$/))
    expect(lines).toContainEqual(expect.stringMatching(/^limits\.ticket-to-pr\.nodes\.build\.maxAttempts\s+5\s+fl0\.yaml$/))
  })
})

describe("fl0.yaml agents", () => {
  const agents = (body: string) => load(folder({ yaml: `agents: ${body}\n` }))

  it("reads the folder's agent slots, overall and per Provider", () => {
    expect(agents("{ max: 3, claude: 2 }").agents).toEqual({ max: 3, claude: 2 })
    expect(load(folder({ yaml: "" })).agents).toEqual({})
  })

  it("refuses a slot count that isn't a whole number above 0, or a Provider it doesn't know", () => {
    expect(() => agents("{ max: 0 }")).toThrow(/^fl0\.yaml: agents\.max: /)
    expect(() => agents("{ max: -1 }")).toThrow(/^fl0\.yaml: agents\.max: /)
    expect(() => agents("{ max: 3, claude: 1.5 }")).toThrow(/^fl0\.yaml: agents\.claude: /)
    expect(() => agents("{ max: 3, gemini: 1 }")).toThrow(/^fl0\.yaml: agents\.gemini: unknown key/)
  })

  it("lists each value in fl0 config", () => {
    const lines = agents("{ max: 3, claude: 2 }").describe({}, {})
    expect(lines).toContainEqual(expect.stringMatching(/^agents\.max\s+3\s+fl0\.yaml$/))
    expect(lines).toContainEqual(expect.stringMatching(/^agents\.claude\s+2\s+fl0\.yaml$/))
  })
})

describe("flows.pauseAfterFailures", () => {
  it("is the folder's default limit of failed Runs in a row, and unset when left out", () => {
    expect(load(folder({ yaml: "flows:\n  pauseAfterFailures: 3\n" })).flowsPauseAfterFailures).toBe(3)
    expect(load(folder({ yaml: "" })).flowsPauseAfterFailures).toBeUndefined()
    expect(() => load(folder({ yaml: "flows:\n  pauseAfterFailures: 0\n" }))).toThrow(/flows\.pauseAfterFailures/)
  })
})
