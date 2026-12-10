import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { GithubApp } from "./app.ts"
import { appRoutes, checkJwt, dir, HOUR, keyPath, stubApi, T0 } from "./stub-api.test-helpers.ts"

afterAll(() => rmSync(dir, { recursive: true, force: true }))

const env = (extra: Record<string, string> = {}) => ({ FL0_GITHUB_APP_ID: "42", FL0_GITHUB_APP_KEY: keyPath, ...extra })

describe("GithubApp.fromEnv", () => {
  it("is undefined when no App is configured", () => {
    expect(GithubApp.fromEnv({})).toBeUndefined()
    expect(GithubApp.fromEnv({ FL0_GITHUB_APP_ID: "", FL0_GITHUB_APP_KEY: "" })).toBeUndefined()
  })

  it("names the missing half when only one of id and key is set", () => {
    expect(() => GithubApp.fromEnv({ FL0_GITHUB_APP_ID: "42" })).toThrow(/FL0_GITHUB_APP_KEY/)
    expect(() => GithubApp.fromEnv({ FL0_GITHUB_APP_KEY: keyPath })).toThrow(/FL0_GITHUB_APP_ID/)
  })

  it("names FL0_GITHUB_APP_KEY and the path when the key file is missing", () => {
    const missing = join(dir, "nope.pem")
    expect(() => GithubApp.fromEnv(env({ FL0_GITHUB_APP_KEY: missing })))
      .toThrow(`github: FL0_GITHUB_APP_KEY points at ${missing}, which can't be read`)
  })

  it("names FL0_GITHUB_APP_INSTALLATION when it isn't a number", () => {
    for (const bad of ["acme", "7/../../app", "7 "]) {
      expect(() => GithubApp.fromEnv(env({ FL0_GITHUB_APP_INSTALLATION: bad })))
        .toThrow(`github: FL0_GITHUB_APP_INSTALLATION is ${bad}, which isn't an installation id`)
    }
  })

  it("fails on a key file of junk without printing its contents", () => {
    const junk = join(dir, "junk.pem")
    writeFileSync(junk, "SECRET-JUNK-CONTENTS")
    let message = ""
    try { GithubApp.fromEnv(env({ FL0_GITHUB_APP_KEY: junk })) } catch (err) { message = (err as Error).message }
    expect(message).toMatch(/FL0_GITHUB_APP_KEY/)
    expect(message).toContain(junk)
    expect(message).not.toContain("SECRET-JUNK")
  })
})

describe("GithubApp tokens", () => {
  it("exchanges a JWT signed with the App key for an installation token", async () => {
    const api = stubApi(appRoutes({ now: () => T0 }))
    const app = GithubApp.fromEnv(env(), { fetch: api.fetch, now: () => T0 })!

    expect(await app.token("o/r")).toBe("ghs_one")
    expect(api.calls.map(c => `${c.method} ${c.path}`)).toEqual(["GET /repos/o/r/installation", "POST /app/installations/7/access_tokens"])
    for (const call of api.calls) {
      expect(call.headers.get("accept")).toBe("application/vnd.github+json")
      expect(call.headers.get("x-github-api-version")).toBeTruthy()
    }
    const claims = checkJwt(api.calls[0]!.headers.get("authorization"))
    expect(claims.iat).toBeLessThanOrEqual(T0 / 1000)
  })

  it("reuses the token until 5 minutes before it expires", async () => {
    let clock = T0
    const api = stubApi(appRoutes({ now: () => clock }))
    const app = GithubApp.fromEnv(env(), { fetch: api.fetch, now: () => clock })!
    const mints = () => api.calls.filter(c => c.path.endsWith("/access_tokens")).length

    expect(await app.token("o/r")).toBe("ghs_one")
    clock += 30 * 60_000
    expect(await app.token("o/r")).toBe("ghs_one")
    expect(mints()).toBe(1)

    clock = T0 + HOUR - 4 * 60_000
    expect(await app.token("o/r")).toBe("ghs_two")
    expect(mints()).toBe(2)
  })

  it("mints one token for concurrent calls", async () => {
    const api = stubApi(appRoutes({ now: () => T0 }))
    const app = GithubApp.fromEnv(env(), { fetch: api.fetch, now: () => T0 })!

    expect(await Promise.all([app.token("o/r"), app.token("o/r"), app.token("o/r")])).toEqual(["ghs_one", "ghs_one", "ghs_one"])
    expect(api.calls.filter(c => c.path.endsWith("/access_tokens"))).toHaveLength(1)
  })

  it("skips the installation lookup when FL0_GITHUB_APP_INSTALLATION is set", async () => {
    const api = stubApi(appRoutes({ now: () => T0 }))
    const app = GithubApp.fromEnv(env({ FL0_GITHUB_APP_INSTALLATION: "7" }), { fetch: api.fetch, now: () => T0 })!

    expect(await app.token("o/r")).toBe("ghs_one")
    expect(api.calls.map(c => c.path)).toEqual(["/app/installations/7/access_tokens"])
  })

  it("asks for a token scoped to the repo", async () => {
    const api = stubApi(appRoutes({ now: () => T0, covers: ["r"] }))
    const app = GithubApp.fromEnv(env(), { fetch: api.fetch, now: () => T0 })!

    await app.token("o/r")

    expect(api.calls.at(-1)!.body).toEqual({ repositories: ["r"] })
  })

  it("names FL0_GITHUB_APP_INSTALLATION when it isn't an installation of the App", async () => {
    const api = stubApi({})
    const app = GithubApp.fromEnv(env({ FL0_GITHUB_APP_INSTALLATION: "99" }), { fetch: api.fetch, now: () => T0 })!

    await expect(app.token("o/r")).rejects.toThrow(
      "github: FL0_GITHUB_APP_INSTALLATION is 99, which isn't an installation of the GitHub App 42")
  })

  it("names the repo and FL0_GITHUB_APP_INSTALLATION when the set installation doesn't cover the repo", async () => {
    const api = stubApi(appRoutes({ now: () => T0, covers: ["elsewhere"] }))
    const app = GithubApp.fromEnv(env({ FL0_GITHUB_APP_INSTALLATION: "7" }), { fetch: api.fetch, now: () => T0 })!

    await expect(app.token("o/r")).rejects.toThrow(
      "github: the GitHub App 42's installation 7 (FL0_GITHUB_APP_INSTALLATION) doesn't cover o/r; add the repo to it or fix FL0_GITHUB_APP_INSTALLATION")
  })

  it("keeps the JWT and the key out of an unexpected API error", async () => {
    const api = stubApi({ "GET /repos/o/r/installation": () => ({ status: 500, body: { message: "boom" } }) })
    const app = GithubApp.fromEnv(env(), { fetch: api.fetch, now: () => T0 })!

    const message = await app.token("o/r").catch((err: Error) => err.message)

    expect(message).toContain("returned 500")
    const jwt = api.calls[0]!.headers.get("authorization")!.replace("Bearer ", "")
    expect(message).not.toContain(jwt)
    expect(message).not.toContain(jwt.split(".")[2])
    expect(message).not.toContain(readFileSync(keyPath, "utf8").split("\n")[1])
  })

  it("names the repo and FL0_GITHUB_APP_INSTALLATION when the App isn't installed", async () => {
    const api = stubApi({})
    const app = GithubApp.fromEnv(env(), { fetch: api.fetch, now: () => T0 })!

    await expect(app.token("o/r")).rejects.toThrow(
      "github: the GitHub App 42 isn't installed on o/r; install it or set FL0_GITHUB_APP_INSTALLATION")
  })
})

describe("GithubApp.identity", () => {
  it("is the bot user's noreply identity, looked up once", async () => {
    const api = stubApi(appRoutes({ now: () => T0 }))
    const app = GithubApp.fromEnv(env(), { fetch: api.fetch, now: () => T0 })!

    const identity = { name: "fl0-bot[bot]", email: "9001+fl0-bot[bot]@users.noreply.github.com" }
    expect(await app.identity()).toEqual(identity)
    expect(await app.identity()).toEqual(identity)
    expect(api.calls.map(c => `${c.method} ${c.path}`)).toEqual(["GET /app", "GET /users/fl0-bot[bot]"])
  })
})
