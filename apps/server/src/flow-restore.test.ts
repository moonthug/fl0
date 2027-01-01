import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FlowVersions, openDb } from "@fl0/db"
import type { Flow } from "@fl0/graph"
import { beforeEach, describe, expect, it } from "vitest"
import { createApp } from "./app.ts"
import { FlowFolder } from "./flows.ts"
import { restoreVersion, saveAsNewFlow } from "./flow-restore.ts"

// bug-fix with an adapter trigger and a cron trigger; `budget` tells its versions apart.
const bugFix = (version: number, budget: number) => ({
  id: "bug-fix",
  name: "Bug fix",
  version,
  policy: { budgetUsd: budget },
  nodes: [
    { id: "ticket", type: "trigger", label: "Ticket ready", source: "adapter", adapter: "itsaplan", event: "issue.queue", config: { project: "PROJ" }, overlap: "skip", x: 0, y: 0 },
    { id: "nightly", type: "trigger", label: "Nightly", source: "cron", cron: "0 2 * * *", catchupMin: 60, x: 0, y: 100 },
    { id: "by-hand", type: "trigger", label: "By hand", source: "manual", x: 0, y: 200 },
    { id: "done", type: "end", label: "Done", x: 200, y: 0 },
  ],
  edges: [
    { id: "t-d", from: { node: "ticket", port: "out" }, to: { node: "done", port: "in" } },
    { id: "n-d", from: { node: "nightly", port: "out" }, to: { node: "done", port: "in" } },
    { id: "h-d", from: { node: "by-hand", port: "out" }, to: { node: "done", port: "in" } },
  ],
})

let dir: string
let flows: FlowFolder
let versions: FlowVersions
let app: ReturnType<typeof createApp>
const file = (id: string) => join(dir, `${id}.json`)
const onDisk = (id: string) => JSON.parse(readFileSync(file(id), "utf8")) as Flow
const put = (body: unknown) => app.request("/api/flows/bug-fix", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })

// v1 to v3, saved from the canvas, each with its own budget.
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "fl0-restore-"))
  flows = new FlowFolder(dir, () => [])
  versions = new FlowVersions(openDb(":memory:"))
  app = createApp({ flows, versions, skills: () => [] })
  for (const [version, budget] of [[0, 10], [1, 20], [2, 30]]) expect((await put(bugFix(version!, budget!))).status).toBe(200)
})

describe("opening an old version as a draft", () => {
  it("saves v2's graph as v4, recorded as a restore of v2, and leaves v3 in the history", async () => {
    const v2 = versions.get("bug-fix", 2)!
    const v3 = versions.get("bug-fix", 3)!
    const res = await put({ ...v2.flow, version: 3, restoredFrom: { version: 2, hash: v2.hash } })

    expect(res.status).toBe(200)
    expect(onDisk("bug-fix")).toMatchObject({ version: 4, policy: { budgetUsd: 20 } })
    expect(onDisk("bug-fix")).not.toHaveProperty("restoredFrom")
    expect(versions.get("bug-fix", 4)).toMatchObject({ source: "restore", parentVersion: 2, parentHash: v2.hash, hash: v2.hash })
    expect(versions.get("bug-fix", 3)).toEqual(v3)
  })

  it("is stale when the file moved on since the draft was opened", async () => {
    const v2 = versions.get("bug-fix", 2)!
    const res = await put({ ...v2.flow, version: 2, restoredFrom: { version: 2 } })

    expect(res.status).toBe(409)
    expect(onDisk("bug-fix").version).toBe(3)
  })
})

describe("restoreVersion", () => {
  it("writes the old graph as the next version", async () => {
    const result = await restoreVersion({ flows, versions }, "bug-fix", 1)

    expect(result).toMatchObject({ ok: true, from: 1, flow: { version: 4, policy: { budgetUsd: 10 } } })
    expect(versions.get("bug-fix", 4)).toMatchObject({ source: "restore", parentVersion: 1, parentHash: versions.get("bug-fix", 1)!.hash })
  })

  it("refuses when the file holds a graph the history hasn't seen, and leaves it alone", async () => {
    const edited = { ...onDisk("bug-fix"), name: "Edited by hand" }
    writeFileSync(file("bug-fix"), JSON.stringify(edited))

    expect(await restoreVersion({ flows, versions }, "bug-fix", 1)).toEqual({ ok: false, reason: "unrecorded" })
    expect(onDisk("bug-fix")).toEqual(edited)
  })

  it("refuses a hand edit that lands, at the same version, between its check and its write", async () => {
    const edited = { ...onDisk("bug-fix"), name: "Edited by hand" }
    const get = flows.get.bind(flows)
    flows.get = async id => {
      const entry = await get(id)
      writeFileSync(file("bug-fix"), JSON.stringify(edited))

      return entry
    }

    expect(await restoreVersion({ flows, versions }, "bug-fix", 1)).toMatchObject({ ok: false, reason: "stale" })
    expect(onDisk("bug-fix")).toEqual(edited)
  })

  it("answers not found for a version that isn't in the history", async () => {
    expect(await restoreVersion({ flows, versions }, "bug-fix", 9)).toEqual({ ok: false, reason: "not found" })
  })
})

describe("saving an old version as a new Flow", () => {
  const copy = (id: string, version = 2) =>
    app.request(`/api/flows/bug-fix/versions/${version}/copy`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) })

  it("writes <new-id>.json at v1 with no adapter or cron trigger, and names its parent", async () => {
    const res = await copy("bug-fix-strict")
    const body = (await res.json()) as { flow: Flow; changedTriggers: { nodeId: string; from: string }[] }

    expect(res.status).toBe(201)
    const written = onDisk("bug-fix-strict")
    expect(written).toMatchObject({ id: "bug-fix-strict", version: 1, policy: { budgetUsd: 20 } })
    const triggers = written.nodes.filter(n => n.type === "trigger")
    expect(triggers.map(n => (n as { source: string }).source)).toEqual(["manual", "manual", "manual"])
    expect(triggers[0]).not.toHaveProperty("adapter")
    expect(triggers[1]).not.toHaveProperty("cron")
    expect(body.changedTriggers).toEqual([{ nodeId: "ticket", label: "Ticket ready", from: "adapter" }, { nodeId: "nightly", label: "Nightly", from: "cron" }])
    expect(versions.get("bug-fix-strict", 1)).toMatchObject({ source: "restore", parentId: "bug-fix", parentVersion: 2, parentHash: versions.get("bug-fix", 2)!.hash })
    expect(onDisk("bug-fix").version).toBe(3)
  })

  it("refuses an id that already exists, and leaves its file untouched", async () => {
    expect((await copy("bug-fix-strict")).status).toBe(201)
    const before = readFileSync(file("bug-fix-strict"), "utf8")
    const res = await copy("bug-fix-strict", 1)

    expect(res.status).toBe(409)
    expect(((await res.json()) as { error: string }).error).toBe('a Flow "bug-fix-strict" already exists')
    expect(readFileSync(file("bug-fix-strict"), "utf8")).toBe(before)
    expect((await copy("bug-fix")).status).toBe(409)
  })

  it("refuses a version whose graph no longer reads as a Flow, and writes nothing", async () => {
    versions.see({ id: "bug-fix", version: 9, nodes: [{ id: "x", type: "retired" }], edges: [] } as unknown as Flow, { source: "git" })
    const res = await copy("bug-fix-strict", 9)

    expect(res.status).toBe(422)
    expect(((await res.json()) as { error: string }).error).toBe("v9 of bug-fix no longer reads as a Flow")
    expect(existsSync(file("bug-fix-strict"))).toBe(false)
  })

  it("refuses an id the history already has, though it has no file", async () => {
    versions.see({ ...bugFix(1, 5), id: "bug-fix-old" } as unknown as Flow, { source: "git" })
    const res = await copy("bug-fix-old")

    expect(res.status).toBe(409)
    expect(((await res.json()) as { error: string }).error).toBe('"bug-fix-old" already has a history, from a Flow since removed: pick another id')
    expect(existsSync(file("bug-fix-old"))).toBe(false)
    expect(versions.list("bug-fix-old")).toHaveLength(1)
  })

  it("never writes over a file another process makes after its check", async () => {
    const theirs = JSON.stringify({ ...bugFix(1, 99), id: "bug-fix-strict" })
    const get = flows.get.bind(flows)
    flows.get = async id => {
      const entry = await get(id)
      if (id === "bug-fix-strict") writeFileSync(file("bug-fix-strict"), theirs)

      return entry
    }

    expect(await saveAsNewFlow({ flows, versions }, "bug-fix", 2, "bug-fix-strict")).toMatchObject({ ok: false, reason: "exists" })
    expect(readFileSync(file("bug-fix-strict"), "utf8")).toBe(theirs)
    expect(versions.list("bug-fix-strict")).toEqual([])
  })

  it("refuses an id that isn't one", async () => {
    expect(await saveAsNewFlow({ flows, versions }, "bug-fix", 2, "Bug Fix")).toMatchObject({ ok: false, reason: "bad id" })
    expect((await copy("Bug Fix")).status).toBe(400)
  })
})
