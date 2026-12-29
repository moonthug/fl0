import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import type { CheckResult } from "../settings.ts"
import { GithubApp } from "./app.ts"
import { checkGithub } from "./check.ts"
import type { Gh, GhResult } from "./gh.ts"
import { createGithub } from "./index.ts"
import { appRoutes, keyPath, stubApi } from "./stub-api.test-helpers.ts"

const REPO = "acme/widgets"
// Not a git checkout, so no origin remote stands in for a missing repo.
const bare = mkdtempSync(join(tmpdir(), "fl0-check-"))
afterAll(() => rmSync(bare, { recursive: true, force: true }))

const ok = (stdout = ""): GhResult => ({ exitCode: 0, stdout, stderr: "" })

// A gh that answers by subcommand and records the env each call had.
function fakeGh(replies: Record<string, GhResult>) {
  const calls: { args: string[]; env?: Record<string, string> }[] = []
  const gh: Gh = async (args, env) => {
    calls.push({ args, env })

    return replies[args.slice(0, 2).join(" ")] ?? { exitCode: 1, stdout: "", stderr: `unstubbed gh ${args.join(" ")}` }
  }

  return { gh, calls }
}

const app = { id: "42", keyFile: keyPath }
const keyText = readFileSync(keyPath, "utf8")

// Neither the App's key nor any GitHub token may reach a person.
function noSecrets(result: CheckResult) {
  const text = JSON.stringify(result)
  expect(text).not.toMatch(/ghs_|gho_|personal-token/)
  expect(text).not.toContain(keyText.split("\n")[1])
}

describe("checkGithub", () => {
  it("names the App's bot and the repo, having seen the repo with the App's token", async () => {
    const { gh, calls } = fakeGh({ "repo view": ok(JSON.stringify({ nameWithOwner: REPO })) })
    const result = await checkGithub({ settings: { repo: REPO, app }, env: {}, gh, fetch: stubApi(appRoutes({ repo: REPO })).fetch })

    expect(result).toEqual({ ok: true, message: "Acts on GitHub as the GitHub App fl0-bot[bot] (app 42), on acme/widgets." })
    expect(calls[0]!.env).toEqual({ GH_TOKEN: "ghs_one" })
    noSecrets(result)
  })

  it("names the gh login without an App, and says what that can't do", async () => {
    const { gh } = fakeGh({ "api user": ok("build-bot\n"), "repo view": ok("{}") })
    const result = await checkGithub({ settings: { repo: REPO }, env: {}, gh })

    expect(result).toEqual({ ok: true, message: "Acts on GitHub as the gh login build-bot, not a GitHub App, so fl0 can't commit or push as itself, on acme/widgets." })
  })

  it("takes the environment over the settings", async () => {
    const { gh, calls } = fakeGh({ "auth token": ok("personal-token\n"), "repo view": ok("{}") })
    const result = await checkGithub({ settings: { repo: "acme/other", account: "nobody" }, env: { FL0_GITHUB_REPO: REPO, FL0_GITHUB_ACCOUNT: "build-bot" }, gh })

    expect(result).toMatchObject({ ok: true, message: expect.stringContaining("the gh login build-bot") })
    expect(calls.map(c => c.args.join(" "))).toEqual(["auth token --hostname github.com --user build-bot", `repo view ${REPO} --json nameWithOwner`])
    noSecrets(result)
  })

  it("keeps the App's token out when gh repeats it", async () => {
    const { gh } = fakeGh({ "repo view": { exitCode: 1, stdout: "", stderr: "HTTP 401: Bad credentials for v1.0123456789abcdef" } })
    const result = await checkGithub({ settings: { repo: REPO, app }, env: {}, gh, fetch: stubApi(appRoutes({ repo: REPO, tokens: ["v1.0123456789abcdef"] })).fetch })

    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("Bad credentials") })
    expect(JSON.stringify(result)).not.toContain("v1.0123456789abcdef")
  })

  it("keeps an account's token out when gh repeats it, whatever its shape", async () => {
    const { gh } = fakeGh({ "auth token": ok("personal-token-0042\n"), "repo view": { exitCode: 1, stdout: "", stderr: "HTTP 401: token personal-token-0042 refused" } })
    const result = await checkGithub({ settings: { repo: REPO, account: "build-bot" }, env: {}, gh })

    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("refused") })
    expect(JSON.stringify(result)).not.toContain("personal-token-0042")
  })

  it("answers as connect would when an App is passed in or turned off", async () => {
    const env = { FL0_GITHUB_APP_ID: "42", FL0_GITHUB_APP_KEY: keyPath }
    const off = await checkGithub({ settings: { repo: REPO }, env, app: null, gh: fakeGh({ "api user": ok("build-bot\n"), "repo view": ok("{}") }).gh, fetch: stubApi({}).fetch })
    const given = GithubApp.fromEnv(env, { fetch: stubApi(appRoutes({ repo: REPO })).fetch })!
    const passed = await checkGithub({ settings: { repo: REPO }, env: {}, app: given, gh: fakeGh({ "repo view": ok("{}") }).gh })

    expect(off).toMatchObject({ ok: true, message: expect.stringContaining("the gh login build-bot") })
    expect(passed).toMatchObject({ ok: true, message: expect.stringContaining("the GitHub App fl0-bot[bot]") })
  })

  it("says which half of the App is missing, and where to set it", async () => {
    const result = await checkGithub({ settings: { repo: REPO, app: { id: "42" } }, env: {}, gh: fakeGh({}).gh })

    expect(result).toEqual({ ok: false, message: "github: missing app.keyFile", fix: expect.stringContaining("Set adapters.github.app.keyFile in fl0.yaml (or FL0_GITHUB_APP_KEY)") })
  })

  it("says there is no repo when neither the settings nor the folder name one", async () => {
    const result = await checkGithub({ settings: {}, env: {}, cwd: bare, gh: fakeGh({}).gh })

    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("no repo"), fix: expect.stringContaining("adapters.github.repo") })
  })

  it("says GitHub refused the App's key", async () => {
    const fetch = stubApi({ "GET /app": () => ({ status: 401, body: { message: "A JSON web token could not be decoded" } }) }).fetch
    const result = await checkGithub({ settings: { repo: REPO, app }, env: {}, gh: fakeGh({}).gh, fetch })

    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("401"), fix: expect.stringContaining("refused the App's key") })
    noSecrets(result)
  })

  it("says the App isn't installed on the repo", async () => {
    const result = await checkGithub({ settings: { repo: REPO, app }, env: {}, gh: fakeGh({}).gh, fetch: stubApi(appRoutes({ repo: "acme/other" })).fetch })

    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("isn't installed on acme/widgets"), fix: expect.stringMatching(/Install the GitHub App on acme\/widgets: https:\/\/github\.com\/apps\/[\w-]+\/installations\/new/) })
  })

  it("says a key file that can't be read, without its contents", async () => {
    const result = await checkGithub({ settings: { repo: REPO, app: { id: "42", keyFile: join(bare, "missing.pem") } }, env: {}, gh: fakeGh({}).gh })

    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("can't be read"), fix: expect.stringContaining("app.keyFile") })
  })

  it("is the adapter's own check, and the adapter connects with the same settings", async () => {
    const { gh, calls } = fakeGh({ "api user": ok("build-bot\n"), "auth token": ok("personal-token\n"), "repo view": ok("{}") })
    const adapter = createGithub({ settings: { repo: REPO, account: "build-bot" }, env: {}, gh })

    expect(await adapter.check!()).toMatchObject({ ok: true })
    await adapter.connect()
    expect(calls.slice(-2).map(c => c.args.join(" "))).toEqual(["auth token --hostname github.com --user build-bot", `repo view ${REPO} --json nameWithOwner`])
  })
})
