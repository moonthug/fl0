import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { adapterSettings } from "./declared.ts"
import { checkGithub, createGithub, githubSettings as gh } from "./github/index.ts"
import { checkItsaplan, createItsaplan, itsaplanSettings as plan } from "./itsaplan/index.ts"
import { checkRocketChat, createRocketChat, rocketchatSettings as rc } from "./rocketchat/index.ts"
import { fakeRocketChat } from "./rocketchat/fake.test-helper.ts"
import { flattenSettings, redact, resolveSettings, settingsFileSchema, whereToSet } from "./settings.ts"

const ADAPTERS = ["github", "itsaplan", "rocketchat"]

// Every .ts file of the package's own code under `dir`, however deep; tests and their helpers don't count.
function sourceFiles(dir = ""): string[] {
  return readdirSync(join(import.meta.dirname, dir), { recursive: true, encoding: "utf8" })
    .filter(f => f.endsWith(".ts") && !f.includes(".test"))
    .map(f => join(dir, f))
}

const read = (file: string) => readFileSync(join(import.meta.dirname, file), "utf8")

// Every FL0_ name the files mention; FL0_GITHUB_* style wildcards in comments don't count.
function envNames(files: string[]): string[] {
  const names = new Set(files.flatMap(f => [...read(f).matchAll(/\bFL0_[A-Z0-9_]+(?![A-Z0-9_*])/g)].map(m => m[0])))

  return [...names].sort()
}

// An env that records each name asked of it, for code that builds a name the scan can't see.
function recordingEnv(values: Record<string, string> = {}) {
  const asked = new Set<string>()
  const env = new Proxy(values, { get: (target, key) => (typeof key === "string" && asked.add(key), target[key as string]) })

  return { env: env as Record<string, string | undefined>, asked }
}

const declaredEnv = (decl: { settings: { env?: string }[] }) => decl.settings.flatMap(s => (s.env ? [s.env] : [])).sort()

describe("each adapter's declared settings", () => {
  it.each([["github", gh], ["itsaplan", plan], ["rocketchat", rc]] as const)("%s names exactly the variables it declares", (dir, decl) => {
    expect(envNames(sourceFiles(dir).filter(f => !f.endsWith("settings.ts")))).toEqual(declaredEnv(decl))
  })

  it("leaves no FL0_ variable to code outside the adapters' own folders", () => {
    const shared = sourceFiles().filter(f => !ADAPTERS.some(a => f.startsWith(`${a}/`)))

    expect(envNames(shared)).toEqual([])
  })

  // Any other read would skip fl0.yaml, and could reach a variable no declaration lists.
  it("reads the environment only to hand it to resolveSettings", () => {
    const stray = sourceFiles()
      .filter(f => f !== "settings.ts")
      .flatMap(f => read(f).split("\n").map((line, i) => ({ at: `${f}:${i + 1}`, code: line.replace(/^\s*\/\/.*$|\s\/\/\s.*$/, "") })))
      .filter(({ code }) => /\bprocess\s*\.\s*env\b|\bprocess\s*\[/.test(code.replaceAll("options.env ?? process.env", "")))

    expect(stray.map(s => s.at)).toEqual([])
  })

  it("is all a checked adapter asks of the environment", async () => {
    const asked = new Set<string>()
    const ok = { exitCode: 0, stdout: "build-bot\n", stderr: "" }
    const github = recordingEnv()
    await checkGithub({ settings: { repo: "acme/widgets" }, env: github.env, gh: async () => ok })
    await createGithub({ settings: { repo: "acme/widgets" }, env: github.env, gh: async () => ok }).connect()
    const itsaplan = recordingEnv({ FL0_ITSAPLAN_URL: "https://plan.example.com/mcp" })
    const connectClient = async () => ({ call: async () => ({ username: "build-bot" }) })
    await checkItsaplan({ env: itsaplan.env, connectClient })
    await createItsaplan({ env: itsaplan.env, connectClient }).connect()
    const fake = fakeRocketChat()
    const rocketchat = recordingEnv({ FL0_ROCKETCHAT_TOKEN: fake.token })
    await checkRocketChat({ settings: { url: fake.url, userId: fake.userId }, env: rocketchat.env, fetch: fake.fetch })
    await createRocketChat({ settings: { url: fake.url, userId: fake.userId }, env: rocketchat.env, fetch: fake.fetch }).connect()

    for (const [recorder, decl] of [[github, gh], [itsaplan, plan], [rocketchat, rc]] as const) {
      expect([...recorder.asked].filter(k => !declaredEnv(decl).includes(k))).toEqual([])
      asked.add(decl.id)
    }
    expect(asked.size).toBe(3)
  })

  it("are on the adapters themselves, and listed by id", () => {
    expect(adapterSettings).toEqual({ github: gh, itsaplan: plan, rocketchat: rc })
    expect(createGithub().settings).toBe(gh)
    expect(createItsaplan().settings).toBe(plan)
    expect(createRocketChat().settings).toBe(rc)
  })

  it.each(Object.values(adapterSettings).map(d => [d.id, d] as const))("%s has examples its own checks accept, and a guide naming only its keys", (_, decl) => {
    const keys = decl.settings.map(s => s.key)
    for (const s of decl.settings) {
      expect(s.schema.safeParse(s.example).success, s.key).toBe(true)
      expect(s.description.length).toBeGreaterThan(10)
      for (const other of s.with ?? []) expect(keys).toContain(other)
    }
    for (const step of decl.guide.steps) for (const key of step.gives ?? []) expect(keys).toContain(key)
  })

  it("gives every secret an env name, since secrets live in .fl0/.env", () => {
    const secrets = Object.values(adapterSettings).flatMap(d => d.settings.filter(s => s.secret))

    expect(secrets.map(s => s.key)).toEqual(["token", "token", "app.secret"])
    for (const s of secrets) expect(s.env).toMatch(/^FL0_/)
  })
})

describe("resolveSettings", () => {
  it("takes the environment over the settings object over the default", () => {
    const r = resolveSettings(gh, { repo: "acme/widgets", account: "build-bot" }, { FL0_GITHUB_ACCOUNT: "ops-bot" })

    expect(r.env).toEqual({ FL0_GITHUB_REPO: "acme/widgets", FL0_GITHUB_ACCOUNT: "ops-bot" })
    expect(r.values).toEqual({ repo: "acme/widgets", account: "ops-bot", signCommits: "off" })
  })

  it("reads nested keys and YAML numbers, and an empty variable as unset", () => {
    const r = resolveSettings(gh, { app: { id: 123, keyFile: "~/keys/app.pem" } }, { FL0_GITHUB_APP_ID: "" })

    expect(r.env).toEqual({ FL0_GITHUB_APP_ID: "123", FL0_GITHUB_APP_KEY: "~/keys/app.pem" })
    expect(r.missing).toEqual([])
  })

  it("lists what is required, or needed alongside something set, with where to set it", () => {
    expect(resolveSettings(rc, { url: "https://chat.example.com" }).missing.map(m => m.message)).toEqual([
      "set adapters.rocketchat.userId in fl0.yaml (or FL0_ROCKETCHAT_USER_ID)",
      "set FL0_ROCKETCHAT_TOKEN in .fl0/.env",
    ])
    expect(resolveSettings(gh, { app: { id: 123 } }).missing.map(m => m.key)).toEqual(["app.keyFile"])
    expect(resolveSettings(gh, {}).missing).toEqual([])
  })

  it("says which values don't fit without repeating them", () => {
    const r = resolveSettings(gh, { signCommits: "gpg", app: { installation: "not-a-number" } })

    expect(r.invalid.map(i => i.key)).toEqual(["app.installation", "signCommits"])
    expect(JSON.stringify(r.invalid)).not.toContain("not-a-number")
  })

  it("notes a secret written in the settings object, and keys it doesn't know", () => {
    const r = resolveSettings(plan, { url: "https://plan.example.com/mcp", token: "s3cret-value", tokn: "x" })

    expect(r.misplaced).toEqual(["token"])
    expect(r.unknown).toEqual(["tokn"])
    expect(r.env.FL0_ITSAPLAN_TOKEN).toBe("s3cret-value")
  })

  it("names a setting with no variable by its key alone", () => {
    expect(whereToSet("rocketchat", rc.settings.find(s => s.key === "room")!)).toBe("adapters.rocketchat.room in fl0.yaml")
  })
})

describe("settingsFileSchema", () => {
  it("takes fl0.yaml's adapters as written", () => {
    expect(settingsFileSchema(gh).parse({ repo: "acme/widgets", app: { id: 123, keyFile: "~/keys/app.pem" } })).toEqual({ repo: "acme/widgets", app: { id: "123", keyFile: "~/keys/app.pem" } })
    expect(settingsFileSchema(rc).safeParse({ url: "https://chat.example.com", room: "#builds" }).success).toBe(true)
  })

  it("refuses a secret, a misspelt key and a bad value", () => {
    expect(settingsFileSchema(plan).safeParse({ url: "https://plan.example.com/mcp", token: "s3cret-value" }).success).toBe(false)
    expect(settingsFileSchema(gh).safeParse({ app: { keyfile: "~/keys/app.pem" } }).success).toBe(false)
    expect(settingsFileSchema(rc).safeParse({ room: "two words" }).success).toBe(false)
  })
})

describe("a url with credentials", () => {
  it("is refused by every url setting, without repeating them", () => {
    const withPassword = "https://bot:hunter2pass@chat.example.com"
    const r = resolveSettings(rc, { url: withPassword, app: { url: withPassword } })
    const i = resolveSettings(plan, { url: withPassword })

    expect([...r.invalid, ...i.invalid].map(p => p.key)).toEqual(["url", "app.url", "url"])
    expect(JSON.stringify([r.invalid, i.invalid])).not.toMatch(/hunter2pass|bot:/)
    expect(settingsFileSchema(rc).safeParse({ url: withPassword }).success).toBe(false)
  })

  it("has its user and password hidden from any text a check answers with", () => {
    expect(redact("GET https://bot:hunter2pass@chat.example.com/api failed", [])).toBe("GET https://[redacted]@chat.example.com/api failed")
    expect(redact("token ghs_abcdefgh1234 and s3cret-value", ["s3cret-value"])).toBe("token [redacted] and [redacted]")
  })
})

describe("flattenSettings", () => {
  it("joins nested keys with dots and skips what isn't a value", () => {
    expect(flattenSettings({ a: { b: 1, c: { d: true } }, e: null, f: ["x"] })).toEqual({ "a.b": "1", "a.c.d": "true" })
    expect(flattenSettings(undefined)).toEqual({})
  })
})
