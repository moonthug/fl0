import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { adapterSettings } from "./declared.ts"
import { createGithub, githubSettings as gh } from "./github/index.ts"
import { createItsaplan, itsaplanSettings as plan } from "./itsaplan/index.ts"
import { createRocketChat, rocketchatSettings as rc } from "./rocketchat/index.ts"
import { flattenSettings, resolveSettings, settingsFileSchema, whereToSet } from "./settings.ts"

// Every FL0_ name an adapter's own code mentions; tests, the declaration and FL0_GITHUB_* style wildcards in comments don't count.
function envNamesRead(dir: string): Set<string> {
  const names = new Set<string>()
  for (const file of readdirSync(join(import.meta.dirname, dir))) {
    if (!file.endsWith(".ts") || file.includes(".test") || file === "settings.ts") continue
    for (const match of readFileSync(join(import.meta.dirname, dir, file), "utf8").matchAll(/\bFL0_[A-Z0-9_]+(?![A-Z0-9_*])/g)) names.add(match[0])
  }

  return names
}

describe("each adapter's declared settings", () => {
  it.each([["github", gh], ["itsaplan", plan], ["rocketchat", rc]] as const)("%s reads exactly the variables it declares", (dir, decl) => {
    const declared = new Set(decl.settings.flatMap(s => (s.env ? [s.env] : [])))

    expect([...envNamesRead(dir)].sort()).toEqual([...declared].sort())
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

describe("flattenSettings", () => {
  it("joins nested keys with dots and skips what isn't a value", () => {
    expect(flattenSettings({ a: { b: 1, c: { d: true } }, e: null, f: ["x"] })).toEqual({ "a.b": "1", "a.c.d": "true" })
    expect(flattenSettings(undefined)).toEqual({})
  })
})
