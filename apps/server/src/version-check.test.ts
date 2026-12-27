import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FlowVersions, openDb } from "@fl0/db"
import { describe, expect, it, vi } from "vitest"
import { createApp } from "./app.ts"
import { FlowFolder } from "./flows.ts"
import { GitHubReleases } from "./releases.ts"
import { isNewer, VersionCheck } from "./version-check.ts"

const HOUR = 60 * 60 * 1000
const source = (latest: () => Promise<string>) => () => ({ latest, page: (tag: string) => `https://example.invalid/${tag}` })

describe("isNewer", () => {
  it("compares by number, not by letter", () => {
    expect(isNewer("v0.100", "v0.99")).toBe(true)
    expect(isNewer("v0.9", "v0.10")).toBe(false)
    expect(isNewer("v0.78", "v0.78")).toBe(false)
    expect(isNewer("v0.78.1", "v0.78")).toBe(true)
  })
})

describe("VersionCheck", () => {
  it("names the running release, and the newest with its page only when it is newer", async () => {
    expect(await new VersionCheck("v0.78", source(async () => "v0.79")).read()).toEqual({ version: "v0.78", latest: "v0.79", url: "https://example.invalid/v0.79" })
    expect(await new VersionCheck("v0.78", source(async () => "v0.78")).read()).toEqual({ version: "v0.78" })
  })

  it("asks at most once an hour, and once for readers at the same moment", async () => {
    let now = 0
    const latest = vi.fn(async () => "v0.79")
    const check = new VersionCheck("v0.78", source(latest), () => now)

    await Promise.all([check.read(), check.read()])
    now = HOUR - 1
    await check.read()
    expect(latest).toHaveBeenCalledTimes(1)
    now = HOUR
    await check.read()
    expect(latest).toHaveBeenCalledTimes(2)
  })

  it("still names the running release when the check fails, keeps what it knew, and waits before asking again", async () => {
    let now = 0
    const latest = vi.fn<() => Promise<string>>().mockResolvedValueOnce("v0.79").mockRejectedValue(new Error("offline"))
    const check = new VersionCheck("v0.78", source(latest), () => now)

    await check.read()
    now = HOUR
    expect((await check.read()).latest).toBe("v0.79")
    await check.read()
    expect(latest).toHaveBeenCalledTimes(2)
    expect(await new VersionCheck("v0.78", () => { throw new Error("no repo") }).read()).toEqual({ version: "v0.78" })
  })

  it("says and asks nothing in a development checkout", async () => {
    const latest = vi.fn(async () => "v0.79")
    expect(await new VersionCheck(undefined, source(latest)).read()).toEqual({})
    expect(latest).not.toHaveBeenCalled()
  })
})

describe("GET /api/version", () => {
  const app = (version?: VersionCheck) => createApp({ flows: new FlowFolder(mkdtempSync(join(tmpdir(), "fl0-flows-")), () => []), versions: new FlowVersions(openDb(":memory:")), skills: () => [], version })

  it("answers with the check's result, and with nothing where there is none", async () => {
    expect(await (await app(new VersionCheck("v0.78", source(async () => "v0.79"))).request("/api/version")).json()).toMatchObject({ version: "v0.78", latest: "v0.79" })
    expect(await (await app().request("/api/version")).json()).toEqual({})
  })
})

describe("GitHubReleases.forInstall", () => {
  it("takes the repo from FL0_RELEASE_REPO, then from the release's own manifest", () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-install-"))
    writeFileSync(join(dir, "release.json"), JSON.stringify({ tag: "v0.78", sha: "a", repo: "owner/project" }))

    expect(GitHubReleases.forInstall(dir, {}).slug).toBe("owner/project")
    expect(GitHubReleases.forInstall(dir, { FL0_RELEASE_REPO: "someone/fork" }).slug).toBe("someone/fork")
    expect(GitHubReleases.forInstall(dir, {}).page("v0.79")).toBe("https://github.com/owner/project/releases/tag/v0.79")
  })
})
