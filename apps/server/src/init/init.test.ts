import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { stripVTControlCharacters } from "node:util"
import type { CheckResult } from "@fl0/adapters"
import { SqliteEventLog, dbOwner, openDb } from "@fl0/db"
import { describe, expect, it } from "vitest"
import { Fl0Config } from "../config/config.ts"
import { defaultsPrompter, INTERRUPT, scriptedPrompter, type Answer } from "./prompter.ts"
import { runInit, type CheckInput, type InitDeps } from "./run.ts"

const smokeFlow = resolve(import.meta.dirname, "../../../../flows/agent-smoke.json")
const SMOKE_IN_FOLDER = join(".fl0", "flows", "agent-smoke.json")
const SECRET = "tok-SECRET-123"
// What init adds to a .gitignore: .fl0 is this machine's, but its Flows are worth committing.
const IGNORED = "/.fl0/*\n!/.fl0/flows/\n"

// A folder to set up and a home with two Claude settings folders, one logged in.
function setup() {
  const root = mkdtempSync(join(tmpdir(), "fl0-init-"))
  const dir = join(root, "widgets")
  const home = join(root, "home")
  mkdirSync(dir)
  mkdirSync(join(home, ".claude"), { recursive: true })
  writeFileSync(join(home, ".claude/.credentials.json"), "{}")
  mkdirSync(join(home, ".claude-work"))
  mkdirSync(join(home, "keys"))
  writeFileSync(join(home, "keys/app.pem"), "", { mode: 0o600 })
  mkdirSync(join(home, ".fl0"))

  return { dir, home }
}

const APP = "github:\n  app:\n    id: \"123456\"\n    keyFile: ~/keys/app.pem\n"

// A machine where an earlier folder's init already saved the GitHub App.
function setupWithApp() {
  const made = setup()
  writeFileSync(join(made.home, ".fl0/machine.yaml"), APP)

  return made
}

// Answers that open one adapter from the settings menu, change it, then save.
const change = (id: string, name: string, ...edits: [string, string, Answer][]): [string | RegExp, Answer][] => [
  ["Set up fl0", "change"],
  ["Settings", id],
  ...edits.flatMap(([key, label, answer]): [string | RegExp, Answer][] => [[new RegExp(`^${name}$`), key], [`${name} ${label}`, answer]]),
  [new RegExp(`^${name}$`), "done"],
  ["Settings", "save"],
]
const turnOff = (id: string, name: string): [string | RegExp, Answer][] => [["Set up fl0", "change"], ["Settings", id], [new RegExp(`^${name}$`), "off"], ["Settings", "save"]]

// git as the folder's repo answers it: an origin on GitHub, .fl0/.env ignored and untracked.
function fakeGit(over: Record<string, string | undefined> = {}, dir = "") {
  const answers: Record<string, string | undefined> = {
    "remote get-url origin": "git@github.com:acme/widgets.git\n",
    "rev-parse --show-toplevel": dir,
    "check-ignore -q .fl0/.env": "",
    ...over,
  }

  return (args: string[]) => answers[args.join(" ")]
}

function deps(home: string, over: Partial<InitDeps> = {}): InitDeps {
  return {
    env: {},
    home,
    which: () => true,
    git: fakeGit(),
    check: async () => ({ ok: true, message: "acts as build-bot on acme/widgets" }),
    fl0Home: join(home, ".fl0"),
    smokeFlow,
    ...over,
  }
}

async function init(dir: string, d: InitDeps, answers: [string | RegExp, Answer][] = [], adapter?: string) {
  const lines: string[] = []
  const prompter = scriptedPrompter(answers, line => lines.push(stripVTControlCharacters(line)))
  const code = await runInit({ cwd: dir, prompter, deps: d, adapter })

  return { code, out: lines.join("\n"), asked: prompter.asked, questions: prompter.asked.map(a => a.question) }
}

async function initYes(dir: string, d: InitDeps) {
  const lines: string[] = []
  const code = await runInit({ cwd: dir, prompter: defaultsPrompter(line => lines.push(stripVTControlCharacters(line))), deps: d })

  return { code, out: lines.join("\n") }
}

const read = (dir: string, file: string) => readFileSync(join(dir, file), "utf8")

// Every file under dir with its bytes, to show nothing changed.
function snapshot(dir: string): Record<string, string> {
  const files: Record<string, string> = {}
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name)
      if (entry.isDirectory()) walk(path)
      else files[path.slice(dir.length)] = readFileSync(path, "utf8")
    }
  }
  walk(dir)

  return files
}

describe("fl0 init in a new folder", () => {
  it("asks one question when it finds everything", async () => {
    const { dir, home } = setupWithApp()
    writeFileSync(join(home, ".claude.json"), JSON.stringify({ mcpServers: { plan: { url: "https://plan.example.com/mcp", headers: { Authorization: `Bearer ${SECRET}` } } } }))

    const { code, out, questions } = await init(dir, deps(home))

    expect(code).toBe(0)
    expect(questions).toEqual(["Set up fl0 with these?"])
    expect(out).toMatch(/✓ Claude +~\/\.claude\n/)
    expect(out).toMatch(/✓ GitHub +acme\/widgets +as the fl0 App/)
    expect(out).toMatch(/✓ itsaplan +plan\.example\.com +from Claude Code/)
    expect(out).toMatch(/○ Rocket\.Chat +off/)
    expect(out).toContain("acts as build-bot")
    expect(out).toMatch(/Ready\. Start it with fl0 up/)
    expect(out).not.toContain(SECRET)
    const yaml = read(dir, "fl0.yaml")
    expect(yaml).toContain("repo: acme/widgets")
    // The App is the machine's, not the folder's.
    expect(yaml).not.toContain("app")
    // Claude Code's own default: written, CLAUDE_CONFIG_DIR would send agents to another login.
    expect(yaml).not.toContain("configDir")
  })

  it("asks only for what is missing, and keeps a secret out of fl0.yaml and the output", async () => {
    const { dir, home } = setupWithApp()
    writeFileSync(join(dir, ".gitignore"), "node_modules\n")

    const { code, out, questions } = await init(dir, deps(home, { env: { FL0_ITSAPLAN_URL: "https://plan.example.com/mcp" } }), [["itsaplan API key", SECRET]])

    expect(code).toBe(0)
    expect(questions).toEqual(["itsaplan API key", "Set up fl0 with these?"])
    expect(out).toMatch(/! itsaplan +plan\.example\.com +needs API key/)
    expect(statSync(join(dir, ".fl0/.env")).mode & 0o777).toBe(0o600)
    expect(read(dir, ".fl0/.env")).toContain(`FL0_ITSAPLAN_TOKEN=${SECRET}`)
    expect(read(dir, "fl0.yaml")).toContain("url: https://plan.example.com/mcp")
    expect(read(dir, "fl0.yaml")).not.toContain(SECRET)
    expect(out).not.toContain(SECRET)
    expect(read(dir, ".gitignore")).toBe(`node_modules\n${IGNORED}`)
    expect(existsSync(join(dir, SMOKE_IN_FOLDER))).toBe(true)
    expect(readdirSync(dir).filter(f => f.includes(".tmp"))).toEqual([])
  })

  it("leaves an adapter off when its missing value is left empty", async () => {
    const { dir, home } = setup()
    const { code, out, questions } = await init(dir, deps(home))

    expect(code).toBe(0)
    expect(questions).toEqual(["GitHub App id", "Set up fl0 with these?"])
    expect(out).toContain("GitHub is off")
    expect(read(dir, "fl0.yaml")).not.toContain("github")
  })

  it("lists the Claude settings folders, marking the one in this shell and any without a login", async () => {
    const { dir, home } = setupWithApp()
    const { asked } = await init(dir, deps(home, { env: { CLAUDE_CONFIG_DIR: join(home, ".claude-work") } }), [["Set up fl0", "change"], ["Settings", "claude"], ["Settings", "save"]])

    const options = asked.find(a => a.question === "Claude settings folder")!.options!
    expect(options.map(o => o.value)).toEqual(["~/.claude", "~/.claude-work", "other"])
    expect(options[1]!.hint).toBe("in this shell, no login")
    expect(options[0]!.hint).toBeUndefined()
  })

  it("leaves a folder fl0 up and fl0 watch can run in with no FL0_* variable set", async () => {
    const { dir, home } = setupWithApp()
    await init(dir, deps(home), [["Set up fl0", "change"], ["Settings", "itsaplan"], ["itsaplan Address", "https://plan.example.com/mcp"], ["itsaplan API key", SECRET], ["Settings", "save"]])

    const config = Fl0Config.load({ cwd: dir, env: {}, home })
    const value = (name: string) => config.settings.find(s => s.name === name)

    expect(value("FL0_DB")?.value).toBe(join(dir, ".fl0/fl0.sqlite"))
    expect(value("FL0_FLOWS")?.value).toBe(join(dir, ".fl0/flows"))
    expect(value("FL0_ITSAPLAN_URL")).toMatchObject({ value: "https://plan.example.com/mcp", source: "fl0.yaml" })
    expect(value("FL0_ITSAPLAN_TOKEN")).toMatchObject({ value: SECRET, source: ".env" })
    expect(value("FL0_GITHUB_APP_ID")).toMatchObject({ value: "123456", source: "machine.yaml" })
    expect(value("CLAUDE_CONFIG_DIR")).toBeUndefined()
  })

  it("asks a bad answer again", async () => {
    const { dir, home } = setupWithApp()
    const { out } = await init(dir, deps(home), change("github", "GitHub", ["repo", "Repo", "not a repo"]).toSpliced(4, 0, ["GitHub Repo", "acme/gadgets"]))

    expect(out).toMatch(/Repo is not owner\/name/)
    expect(read(dir, "fl0.yaml")).toContain("repo: acme/gadgets")
  })

  it("changes nothing on Cancel", async () => {
    const { dir, home } = setupWithApp()
    const { code, out } = await init(dir, deps(home), [["Set up fl0", "cancel"]])

    expect(code).toBe(130)
    expect(out).toContain("nothing was changed")
    expect(readdirSync(dir)).toEqual([])
  })
})

describe("fl0 init and the machine's GitHub App", () => {
  const machine = (home: string) => read(home, ".fl0/machine.yaml")

  it("asks for it once, then uses it in every folder", async () => {
    const { dir, home } = setup()
    const first = await init(dir, deps(home), [["GitHub App id", "123456"], ["GitHub Key file", "~/keys/app.pem"]])
    expect(first.questions).toEqual(["GitHub App id", "GitHub Key file", "Set up fl0 with these?"])
    expect(machine(home)).toContain(APP)
    expect(statSync(join(home, ".fl0/machine.yaml")).mode & 0o777).toBe(0o600)
    expect(read(dir, "fl0.yaml")).not.toContain("123456")

    const next = join(dir, "../gadgets")
    mkdirSync(next)
    expect((await init(next, deps(home))).questions).toEqual(["Set up fl0 with these?"])
  })

  it("saves the one the shell sets, without asking", async () => {
    const { dir, home } = setup()
    const { questions } = await init(dir, deps(home, { env: { FL0_GITHUB_APP_ID: "123456", FL0_GITHUB_APP_KEY: join(home, "keys/app.pem") } }))

    expect(questions).toEqual(["Set up fl0 with these?"])
    expect(machine(home)).toContain(APP)
  })

  it("never replaces the machine's App with the shell's", async () => {
    const { dir, home } = setupWithApp()
    await init(dir, deps(home, { env: { FL0_GITHUB_APP_ID: "999", FL0_GITHUB_APP_KEY: join(home, "keys/app.pem") } }))

    expect(machine(home)).toBe(APP)
  })

  it("leaves a folder's own App in its fl0.yaml", async () => {
    const { dir, home } = setup()
    const yaml = "adapters:\n  github:\n    repo: acme/widgets\n    app: { id: 7, keyFile: ~/keys/app.pem }\n"
    writeFileSync(join(dir, "fl0.yaml"), yaml)
    await init(dir, deps(home))

    expect(read(dir, "fl0.yaml")).toBe(yaml)
    expect(existsSync(join(home, ".fl0/machine.yaml"))).toBe(false)
  })

  it("asks again for a key file that isn't there, and warns of one others can read", async () => {
    const { dir, home } = setup()
    chmodSync(join(home, "keys/app.pem"), 0o644)
    const { out } = await init(dir, deps(home), [["GitHub App id", "123456"], ["GitHub Key file", "~/keys/none.pem"], ["GitHub Key file", "~/keys/app.pem"]])

    expect(out).toContain("No file at ~/keys/none.pem")
    expect(out).toContain("chmod 600 ~/keys/app.pem")
  })

  it("never offers to act as a person's gh login", async () => {
    const { dir, home } = setupWithApp()
    const { asked } = await init(dir, deps(home, { env: { FL0_GITHUB_ACCOUNT: "sam" } }), change("github", "GitHub"))

    expect(asked.find(a => a.question === "GitHub")!.options!.map(o => o.value)).toEqual(["repo", "app.id", "app.keyFile", "app.installation", "signCommits", "off", "done"])
    expect(read(dir, "fl0.yaml")).not.toContain("account")
  })
})

describe("fl0 init in a folder already set up", () => {
  const yaml = [
    "# fl0 for widgets",
    "claude:",
    "  configDir: ~/.claude-work   # the team login",
    "",
    "adapters:",
    "  # where the code lives",
    "  github:",
    "    repo: acme/widgets",
    "  itsaplan:",
    "    url: https://plan.example.com/mcp # tickets",
    "",
  ].join("\n")
  const env = "# mine\nFL0_ITSAPLAN_TOKEN=old-token\nOTHER=1\n"

  function configured() {
    const { dir, home } = setupWithApp()
    writeFileSync(join(dir, "fl0.yaml"), yaml)
    mkdirSync(join(dir, ".fl0/flows"), { recursive: true })
    writeFileSync(join(dir, ".fl0/.env"), env, { mode: 0o644 })
    writeFileSync(join(dir, ".fl0/flows/agent-smoke.json"), "{}")

    return { dir, home }
  }

  it("shows what is there and changes only the answer that differs, comments and all", async () => {
    const { dir, home } = configured()
    const { code, asked } = await init(dir, deps(home), change("github", "GitHub", ["repo", "Repo", "acme/gadgets"]))

    expect(code).toBe(0)
    expect(asked.find(a => a.question === "GitHub Repo")?.initial).toBe("acme/widgets")
    expect(read(dir, "fl0.yaml")).toBe(yaml.replace("acme/widgets", "acme/gadgets"))
    expect(read(dir, ".fl0/.env")).toBe(env)
    expect(statSync(join(dir, ".fl0/.env")).mode & 0o777).toBe(0o600)
  })

  it("changes no file when nothing is different, and doesn't add the agent-smoke Flow back", async () => {
    const { dir, home } = configured()
    rmSync(join(dir, SMOKE_IN_FOLDER))
    await init(dir, deps(home))

    expect(read(dir, "fl0.yaml")).toBe(yaml)
    expect(read(dir, ".fl0/.env")).toBe(env)
    expect(existsSync(join(dir, SMOKE_IN_FOLDER))).toBe(false)
  })

  it("replaces a secret given anew, keeping every other line of .env, and keeps it on an empty answer", async () => {
    const { dir, home } = configured()
    await init(dir, deps(home), change("itsaplan", "itsaplan", ["token", "API key", SECRET]))
    expect(read(dir, ".fl0/.env")).toBe(`# mine\nFL0_ITSAPLAN_TOKEN=${SECRET}\nOTHER=1\n`)

    await init(dir, deps(home), change("itsaplan", "itsaplan", ["token", "API key", ""]))
    expect(read(dir, ".fl0/.env")).toContain(SECRET)
  })

  it("clears an optional setting on an empty answer", async () => {
    const { dir, home } = configured()
    await init(dir, deps(home), change("github", "GitHub", ["app.installation", "Installation id", "77"]))
    expect(read(dir, "fl0.yaml")).toMatch(/installation: "?77/)

    await init(dir, deps(home), change("github", "GitHub", ["app.installation", "Installation id", ""]))
    expect(read(dir, "fl0.yaml")).not.toContain("installation")
  })

  it("with --adapter, asks only about that adapter", async () => {
    const { dir, home } = configured()
    const { questions } = await init(dir, deps(home), [], "github")

    expect(questions).toEqual(["GitHub"])
  })

  it("moves a setting .fl0/.env holds to fl0.yaml, so the old line can't hide a new answer", async () => {
    const { dir, home } = setupWithApp()
    mkdirSync(join(dir, ".fl0"))
    writeFileSync(join(dir, ".fl0/.env"), "# mine\nFL0_GITHUB_REPO=acme/old\nOTHER=1\n")

    const { asked } = await init(dir, deps(home), change("github", "GitHub", ["repo", "Repo", "acme/new"]))

    expect(asked.find(a => a.question === "GitHub Repo")?.initial).toBe("acme/old")
    expect(read(dir, ".fl0/.env")).toBe("# mine\nOTHER=1\n")
    const repo = Fl0Config.load({ cwd: dir, env: {}, home }).settings.find(s => s.name === "FL0_GITHUB_REPO")
    expect(repo).toMatchObject({ value: "acme/new", source: "fl0.yaml" })
  })

  it("removes an adapter turned off, its settings from fl0.yaml and its variables from .env", async () => {
    const { dir, home } = configured()
    const { code } = await init(dir, deps(home), turnOff("itsaplan", "itsaplan"))

    expect(code).toBe(0)
    const after = read(dir, "fl0.yaml")
    expect(after).not.toContain("itsaplan")
    expect(after).toContain("# fl0 for widgets")
    expect(after).toContain("# where the code lives")
    expect(after).toContain("repo: acme/widgets")
    expect(read(dir, ".fl0/.env")).toBe("# mine\nOTHER=1\n")

    const again = await init(dir, deps(home))
    expect(again.out).toMatch(/○ itsaplan +off/)
  })

  it("says the shell still sets an adapter turned off, without showing the value", async () => {
    const { dir, home } = configured()
    const { out } = await init(dir, deps(home, { env: { FL0_ITSAPLAN_TOKEN: SECRET } }), turnOff("itsaplan", "itsaplan"))

    expect(out).toMatch(/! FL0_ITSAPLAN_TOKEN is set in the shell/)
    expect(out).not.toContain(SECRET)
  })

  it("started in a subfolder, sets up the folder above that has the fl0.yaml", async () => {
    const { dir, home } = configured()
    const sub = join(dir, "src/deep")
    mkdirSync(sub, { recursive: true })

    const { code, asked } = await init(sub, deps(home), change("github", "GitHub", ["repo", "Repo", "acme/gadgets"]))

    expect(code).toBe(0)
    expect(asked.find(a => a.question === "Folder to set up")).toMatchObject({ initial: dir })
    expect(asked.find(a => a.question === "GitHub Repo")?.initial).toBe("acme/widgets")
    expect(read(dir, "fl0.yaml")).toBe(yaml.replace("acme/widgets", "acme/gadgets"))
    expect(existsSync(join(sub, "fl0.yaml"))).toBe(false)
    expect(existsSync(join(sub, ".fl0"))).toBe(false)
  })

  it("started in a subfolder, sets the subfolder up when that is chosen", async () => {
    const { dir, home } = configured()
    const sub = join(dir, "src")
    mkdirSync(sub)

    await init(sub, deps(home), [["Folder to set up", sub]])

    expect(existsSync(join(sub, "fl0.yaml"))).toBe(true)
    expect(read(dir, "fl0.yaml")).toBe(yaml)
  })

  it("asks no folder when started in the folder that has the fl0.yaml", async () => {
    const { dir, home } = configured()
    const { asked } = await init(dir, deps(home))

    expect(asked.map(a => a.question)).not.toContain("Folder to set up")
  })
})

describe("fl0 init --yes", () => {
  it("takes what it finds without asking: the environment's FL0_* values and the origin repo", async () => {
    const { dir, home } = setupWithApp()
    const { code, out } = await initYes(dir, deps(home, { env: { FL0_ITSAPLAN_URL: "https://plan.example.com/mcp", FL0_ITSAPLAN_TOKEN: SECRET } }))

    expect(code).toBe(0)
    const yaml = read(dir, "fl0.yaml")
    expect(yaml).toContain("repo: acme/widgets")
    expect(yaml).toContain("url: https://plan.example.com/mcp")
    expect(yaml).not.toContain(SECRET)
    expect(read(dir, ".fl0/.env")).toContain(`FL0_ITSAPLAN_TOKEN=${SECRET}`)
    expect(out).not.toContain(SECRET)
  })

  it("fails clearly when an adapter someone set up is missing a value", async () => {
    const { dir, home } = setup()
    const { code, out } = await initYes(dir, deps(home, { env: { FL0_ROCKETCHAT_URL: "https://chat.example.com" } }))

    expect(code).toBe(1)
    expect(out).toMatch(/Rocket\.Chat Bot user id needs a value: set adapters\.rocketchat\.userId in fl0\.yaml/)
    expect(existsSync(join(dir, "fl0.yaml"))).toBe(false)
  })

  it("leaves off an adapter it only found, when that is missing a value", async () => {
    const { dir, home } = setup()
    const { code, out } = await initYes(dir, deps(home))

    expect(code).toBe(0)
    expect(out).toContain("GitHub is left off: it needs App id, Key file")
    expect(read(dir, "fl0.yaml")).not.toContain("github")
  })
})

describe("fl0 init checks each adapter", () => {
  const failing = { ok: false as const, message: "github: the App isn't installed on acme/widgets", fix: "Install it." }

  it("shows what to fix when a check fails, and checks again", async () => {
    const { dir, home } = setupWithApp()
    const results: CheckResult[] = [failing, { ok: true, message: "acts as fl0-app[bot]" }]

    const { code, out } = await init(dir, deps(home, { check: async () => results.shift()! }), [["GitHub isn't working yet", "again"]])

    expect(code).toBe(0)
    expect(out).toContain("isn't installed on acme/widgets\nInstall it.")
    expect(out).toContain("acts as fl0-app[bot]")
    expect(out).toContain("Ready.")
  })

  it("lets its settings be changed, and saves them before checking again", async () => {
    const { dir, home } = setupWithApp()
    const results: CheckResult[] = [failing, { ok: true, message: "acts as fl0-app[bot]" }]

    await init(dir, deps(home, { check: async () => results.shift()! }), [["GitHub isn't working yet", "change"], [/^GitHub$/, "repo"], ["GitHub Repo", "acme/gadgets"], [/^GitHub$/, "done"]])

    expect(read(dir, "fl0.yaml")).toContain("repo: acme/gadgets")
  })

  it("says which adapter is still to fix when it is left", async () => {
    const { dir, home } = setupWithApp()
    const { code, out } = await init(dir, deps(home, { check: async () => failing }), [["GitHub isn't working yet", "leave"]])

    expect(code).toBe(0)
    expect(out).toContain("GitHub still to fix. Then: fl0 init --adapter github")
  })
})

describe("fl0 init stopped part-way", () => {
  it("leaves the folder and the machine's App as they were and exits 130", async () => {
    const { dir, home } = setup()
    writeFileSync(join(dir, "fl0.yaml"), "# mine\nflows: flows\nadapters: { github: {} }\n")
    writeFileSync(join(dir, ".gitignore"), "node_modules\n")
    const before = [snapshot(dir), snapshot(home)]

    const { code, out } = await init(dir, deps(home), [["GitHub App id", "123456"], ["GitHub Key file", INTERRUPT]])

    expect(code).toBe(130)
    expect(out).toContain("nothing was changed")
    expect([snapshot(dir), snapshot(home)]).toEqual(before)
  })
})

describe("fl0 init warns", () => {
  it("of missing tools, a Claude settings folder with no login, and a secret git would track", async () => {
    const { dir, home } = setupWithApp()
    const which = (tool: string) => tool === "git"
    const git = fakeGit({ "ls-files --error-unmatch .fl0/.env": ".fl0/.env\n" }, dir)

    const { out } = await init(dir, deps(home, { which, git, env: { FL0_ITSAPLAN_URL: "https://plan.example.com/mcp", FL0_ITSAPLAN_TOKEN: SECRET } }), [
      ["Set up fl0", "change"],
      ["Settings", "claude"],
      ["Claude settings folder", "~/.claude-work"],
      ["Settings", "save"],
    ])

    expect(out).toMatch(/gh is not on PATH/)
    expect(out).toMatch(/claude is not on PATH/)
    expect(out).not.toMatch(/git is not on PATH/)
    expect(out).toMatch(/~\/.claude-work has no login/)
    expect(out).toMatch(/\.fl0\/\.env is tracked by git/)
  })

  it("creates a .gitignore in a git repo without one, and never ignores fl0.yaml", async () => {
    const { dir, home } = setupWithApp()
    const { out } = await init(dir, deps(home, { git: fakeGit({}, dir) }))

    expect(read(dir, ".gitignore")).toBe(IGNORED)
    expect(out).toMatch(/Saved .*\.gitignore/)
  })
})

describe("fl0 init in a real git repo", () => {
  it("keeps .fl0/.env out of git and the folder's Flows committable", async () => {
    const { dir, home } = setup()
    execFileSync("git", ["init", "-q"], { cwd: dir })
    writeFileSync(join(dir, ".gitignore"), "node_modules\n")
    const git = (args: string[], cwd: string) => {
      try {
        return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      } catch {
        return undefined
      }
    }

    await init(dir, deps(home, { git, env: { FL0_ITSAPLAN_URL: "https://plan.example.com/mcp", FL0_ITSAPLAN_TOKEN: SECRET } }))

    expect(git(["check-ignore", "-q", ".fl0/.env"], dir)).toBeDefined()
    expect(git(["check-ignore", "-q", ".fl0/fl0.sqlite"], dir)).toBeDefined()
    expect(git(["check-ignore", "-q", SMOKE_IN_FOLDER], dir)).toBeUndefined()
    expect(git(["check-ignore", "-q", "fl0.yaml"], dir)).toBeUndefined()
  })
})

describe("fl0 init and the shell's own FL0_* variables", () => {
  it("says a shell variable wins over a value init writes that differs from it, without showing either", async () => {
    const { dir, home } = setupWithApp()
    const env = { FL0_ITSAPLAN_URL: "https://plan.example.com/mcp", FL0_ITSAPLAN_TOKEN: "stale-shell-token", FL0_GITHUB_REPO: "acme/old" }

    const { out } = await init(dir, deps(home, { env }), [
      ...change("github", "GitHub", ["repo", "Repo", "acme/new"]).slice(0, -1),
      ...change("itsaplan", "itsaplan", ["token", "API key", SECRET]).slice(1),
    ])

    expect(out).toMatch(/FL0_ITSAPLAN_TOKEN is set in the shell and wins over \.fl0\/\.env: unset it/)
    expect(out).toMatch(/FL0_GITHUB_REPO is set in the shell and wins over fl0\.yaml: unset it/)
    expect(out).not.toContain(SECRET)
    expect(out).not.toContain("stale-shell-token")
  })

  it("says nothing when the value written is the shell's", async () => {
    const { dir, home } = setupWithApp()
    const { out } = await init(dir, deps(home, { env: { FL0_GITHUB_REPO: "acme/widgets" } }))

    expect(out).not.toMatch(/set in the shell/)
  })
})

// A database with one Run in it, its connection left open as a running server's would be, so the Run is still in the write-ahead log.
// Closed again, as the move refuses a database some process still has open.
function pastRuns(path: string) {
  const db = openDb(path)
  new SqliteEventLog(db).append({ kind: "run.started", runId: "run-1", flowId: "t", flowVersion: 1, trigger: {} })
  db.$client.close()
}
const runsIn = (path: string) => new SqliteEventLog(openDb(path)).read("run-1").length

describe("fl0 init finds a database from before", () => {
  it("copies the one in ~/.fl0 for the repo fl0 was built in, through SQLite, when asked to", async () => {
    const { dir, home } = setup()
    pastRuns(join(home, ".fl0/fl0.db"))

    // The launcher on disk says which repo the shared database belonged to.
    mkdirSync(join(home, ".fl0/bin"))
    writeFileSync(join(home, ".fl0/bin/fl0"), `FL0_REPO='${dir}'\n`)

    const { asked } = await init(dir, deps(home), [["Copy the Runs", true]])

    expect(asked.map(a => a.question)).toContain(`Copy the Runs from ${join(home, ".fl0/fl0.db")}?`)
    expect(existsSync(join(dir, ".fl0/fl0.sqlite-shm"))).toBe(false)
    expect(runsIn(join(dir, ".fl0/fl0.sqlite"))).toBe(1)
  })

  it("copies the folder's own .fl0/fl0.db when asked to", async () => {
    const { dir, home } = setup()
    pastRuns(join(dir, ".fl0/fl0.db"))

    await init(dir, deps(home), [["Copy the Runs", true]])

    expect(runsIn(join(dir, ".fl0/fl0.sqlite"))).toBe(1)
  })

  it("copies to the database fl0.yaml names", async () => {
    const { dir, home } = setup()
    writeFileSync(join(dir, "fl0.yaml"), "db: runs/fl0.sqlite\n")
    pastRuns(join(dir, ".fl0/fl0.db"))

    await init(dir, deps(home), [["Copy the Runs", true]])

    expect(runsIn(join(dir, "runs/fl0.sqlite"))).toBe(1)
    expect(existsSync(join(dir, ".fl0/fl0.sqlite"))).toBe(false)
  })

  it("doesn't offer it once the database fl0.yaml names is there", async () => {
    const { dir, home } = setup()
    writeFileSync(join(dir, "fl0.yaml"), "db: runs/fl0.sqlite\n")
    pastRuns(join(dir, ".fl0/fl0.db"))
    pastRuns(join(dir, "runs/fl0.sqlite"))

    const { asked } = await init(dir, deps(home))

    expect(asked.map(a => a.question).filter(q => q.startsWith("Copy the Runs"))).toEqual([])
  })

  it("doesn't offer ~/.fl0's to a folder the launcher wasn't written for", async () => {
    const { dir, home } = setup()
    pastRuns(join(home, ".fl0/fl0.db"))
    mkdirSync(join(home, ".fl0/bin"))
    writeFileSync(join(home, ".fl0/bin/fl0"), `FL0_REPO='${join(home, "elsewhere")}'\n`)

    const { asked } = await init(dir, deps(home))

    expect(asked.map(a => a.question).filter(q => q.startsWith("Copy the Runs"))).toEqual([])
  })

  it("still offers it when the database fl0 will use is there but holds no Runs", async () => {
    const { dir, home } = setup()
    pastRuns(join(dir, ".fl0/fl0.db"))
    openDb(join(dir, ".fl0/fl0.sqlite")).$client.close()

    await init(dir, deps(home), [["Copy the Runs", true]])

    expect(runsIn(join(dir, ".fl0/fl0.sqlite"))).toBe(1)
  })

  it("claims the copied database for this folder", async () => {
    const { dir, home } = setup()
    pastRuns(join(dir, ".fl0/fl0.db"))

    await init(dir, deps(home), [["Copy the Runs", true]])

    expect(dbOwner(join(dir, ".fl0/fl0.sqlite"))).toBe(realpathSync(dir))
  })

  it("leaves it when declined", async () => {
    const { dir, home } = setup()
    pastRuns(join(dir, ".fl0/fl0.db"))

    await init(dir, deps(home), [["Copy the Runs", false]])

    expect(existsSync(join(dir, ".fl0/fl0.sqlite"))).toBe(false)
  })
})

describe("fl0 init and Claude Code's default settings folder", () => {
  it("removes a written ~/.claude when the shell sets no CLAUDE_CONFIG_DIR", async () => {
    const { dir, home } = setup()
    writeFileSync(join(dir, "fl0.yaml"), "# mine\nclaude:\n  configDir: ~/.claude\ndb: runs.sqlite\n")

    await init(dir, deps(home))

    expect(read(dir, "fl0.yaml")).toBe("# mine\ndb: runs.sqlite\n")
  })

  it("writes ~/.claude when the shell sets it, so fl0 runs with the same one anywhere", async () => {
    const { dir, home } = setup()
    await init(dir, deps(home, { env: { CLAUDE_CONFIG_DIR: join(home, ".claude") } }))

    expect(read(dir, "fl0.yaml")).toContain("configDir: ~/.claude\n")
  })
})

describe("fl0 init checks what fl0 up will use", () => {
  it("resolves a relative key file against the folder, as the loader does", async () => {
    const { dir, home } = setup()
    const seen: CheckInput[] = []
    const check = async (_id: string, input: CheckInput) => {
      seen.push(input)
      return { ok: true as const, message: "acts as fl0-app[bot]" }
    }

    mkdirSync(join(dir, "keys"))
    writeFileSync(join(dir, "keys/app.pem"), "", { mode: 0o600 })
    writeFileSync(join(dir, "fl0.yaml"), "adapters: { github: { app: { id: 123456, keyFile: keys/app.pem } } }\n")

    await init(dir, deps(home, { check }))

    expect(seen[0]!.env.FL0_GITHUB_APP_KEY).toBe(join(dir, "keys/app.pem"))
    expect(seen[0]!.env.FL0_GITHUB_REPO).toBe("acme/widgets")
  })

  it("reports a fl0.yaml the loader refuses as the check's failure", async () => {
    const { dir, home } = setup()
    writeFileSync(join(dir, "fl0.yaml"), "bogus: 1\nadapters: { github: { repo: acme/widgets, app: { id: 1, keyFile: ~/keys/app.pem } } }\n")

    const { out } = await init(dir, deps(home), [["GitHub isn't working yet", "leave"]])

    expect(out).toMatch(/✗ GitHub: fl0\.yaml: bogus: unknown key/)
  })
})
