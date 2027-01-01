import { createGithub, itsaplan, rocketchat } from "@fl0/adapters"
import { FlowVersions, openDb } from "@fl0/db"
import { describe, expect, it } from "vitest"
import { adapters } from "./adapters.ts"
import { createApp } from "./app.ts"
import { channelCatalog, outputCatalog } from "./catalog.ts"
import { createFl0 } from "./fl0-adapter/index.ts"
import { FlowFolder } from "./flows.ts"

const properties = (schema: unknown) => Object.keys((schema as { properties?: object }).properties ?? {})

type Described = { properties?: Record<string, { description?: string }> }

// Each key's name, as schema.key, when it has no description for the canvas to show.
const undescribed = (schemas: Record<string, unknown>) => Object.entries(schemas).flatMap(([name, schema]) =>
  Object.entries((schema as Described).properties ?? {}).filter(([, p]) => !p.description?.trim()).map(([key]) => `${name}.${key}`))

describe("outputCatalog", () => {
  const github = createGithub({ repo: "acme/widgets", gh: async () => ({ exitCode: 1, stdout: "", stderr: "" }) })
  const fl0 = createFl0({ open: () => { throw new Error("not reached") } })
  const catalog = outputCatalog({ github, itsaplan, rocketchat, fl0 })

  it("describes every op's output and trigger's payload as JSON Schema", () => {
    expect(Object.keys(catalog.github!.ops).sort()).toEqual(Object.keys(github.ops).sort())
    expect(properties(catalog.github!.ops.openPullRequest)).toEqual(["number", "url", "created"])
    expect(Object.keys(catalog.itsaplan!.triggers).sort()).toEqual(Object.keys(itsaplan.triggers).sort())
  })

  it("keeps nested objects, such as the issue an itsaplan op returns", () => {
    const issue = (catalog.itsaplan!.ops.moveIssue as { properties: { issue: unknown } }).properties.issue

    expect(properties(issue)).toContain("key")
    expect(properties(catalog.itsaplan!.ops.moveIssue)).toEqual(["issue", "moved"])
  })

  it("describes the rocketchat ops and message.received payload", () => {
    expect(Object.keys(catalog.rocketchat!.ops).sort()).toEqual(["react", "readMessage", "reply", "sendMessage"])
    expect(properties(catalog.rocketchat!.ops.sendMessage)).toEqual(["msgId"])
    expect(properties(catalog.rocketchat!.ops.reply)).toEqual(["msgId"])
    expect(properties(catalog.rocketchat!.ops.react)).toEqual(["msgId"])
    expect(properties(catalog.rocketchat!.ops.readMessage)).toEqual(["sender", "body", "mine", "threadRoot"])
    expect(properties(catalog.rocketchat!.triggers["message.received"])).toEqual(["room", "sender", "body", "msgId", "threadRoot"])
  })

  it("describes what each op takes and each trigger is configured with, input side", () => {
    expect(Object.keys(catalog.github!.opInputs!).sort()).toEqual(Object.keys(github.ops).sort())
    expect(Object.keys(catalog.rocketchat!.triggerConfigs!)).toEqual(["message.received", "message.edited", "reaction.added"])
    // Input side, so a key with a default is optional and a flag takes its string form.
    expect((catalog.github!.opInputs!.openPullRequest as { required?: string[] }).required).toEqual(["head", "title"])
    expect(properties(catalog.github!.opInputs!.openPullRequest)).toEqual(["repo", "head", "base", "title", "body", "draft", "update", "labels"])
    expect(properties(catalog.itsaplan!.triggerConfigs!["issue.queue"])).toEqual(["project", "intervalSec", "state", "delegate", "type", "exceptType", "reviewColumn", "concurrency"])
  })

  it.each(["github", "itsaplan", "rocketchat", "fl0"])("gives every key of every %s op input and trigger config a description", id => {
    expect(undescribed(catalog[id]!.opInputs!)).toEqual([])
    expect(undescribed(catalog[id]!.triggerConfigs!)).toEqual([])
  })

  // A key typed as text shows its first example, or else its default, as a placeholder; true/false and enums are picked from a list.
  it.each(["github", "itsaplan", "rocketchat", "fl0"])("gives every free-text key of every %s op input and trigger config an example or a default", id => {
    type Key = { type?: unknown; enum?: unknown; anyOf?: Key[]; examples?: unknown[]; default?: unknown }
    const picked = (k: Key): boolean => k.enum !== undefined || [k.type].flat().includes("boolean") || (k.anyOf?.some(picked) ?? false)
    const shown = (k: Key) => !!k.examples?.length || (k.default !== undefined && k.default !== "" && !(Array.isArray(k.default) && !k.default.length))
    const bare = (schemas: Record<string, unknown>) => Object.entries(schemas).flatMap(([name, schema]) =>
      Object.entries((schema as { properties?: Record<string, Key> }).properties ?? {}).filter(([, k]) => !picked(k) && !shown(k)).map(([key]) => `${name}.${key}`))

    expect(bare(catalog[id]!.opInputs!)).toEqual([])
    expect(bare(catalog[id]!.triggerConfigs!)).toEqual([])
  })

  it("keeps a shared key's description wherever it is used", () => {
    const repo = (schema: unknown) => (schema as Described).properties!.repo!.description

    expect(repo(catalog.github!.opInputs!.comment)).toMatch(/owner\/name/)
    expect(repo(catalog.github!.opInputs!.push)).toEqual(repo(catalog.github!.opInputs!.comment))
  })

  it("lists fl0's own ops and triggers on /api/catalog, for the canvas", async () => {
    const app = createApp({ flows: new FlowFolder("/nowhere"), versions: new FlowVersions(openDb(":memory:")), skills: () => [], catalog: outputCatalog(adapters) })
    const { fl0: listed } = (await (await app.request("/api/catalog")).json()) as typeof catalog

    expect(Object.keys(listed!.ops)).toEqual(["listRuns", "lastOutputs", "readRun", "redact", "scorecard", "flowVersions", "flowStats", "setFlowEnabled", "retryRun"])
    expect(properties(listed!.opInputs!.flowStats)).toEqual(["flow", "days"])
    expect(properties(listed!.opInputs!.setFlowEnabled)).toEqual(["flow", "enabled"])
    expect(Object.keys(listed!.triggers)).toEqual(["run.finished", "run.overspent", "version.settled"])
    expect(properties(listed!.triggerConfigs!["run.finished"])).toEqual(["flow", "status", "ending", "maxAgeMin", "intervalSec"])
    expect(listed!.icon).toBeDefined()
    expect(Object.entries(adapters.fl0!.ops).map(([name, op]) => [name, op.effect])).toEqual([["listRuns", "read"], ["lastOutputs", "read"], ["readRun", "read"], ["redact", "read"], ["scorecard", "read"], ["flowVersions", "read"],
      ["flowStats", "read"], ["setFlowEnabled", "idempotent"], ["retryRun", "keyed"]])
  })

  it("carries each adapter's icon, and none for an adapter without one", () => {
    expect(catalog.github!.icon).toEqual(github.icon)
    expect(catalog.itsaplan!.icon).toEqual(itsaplan.icon)
    expect(catalog.rocketchat!.icon).toEqual(rocketchat.icon)
    expect(catalog.github!.icon).toBeDefined()
    expect(outputCatalog({ bare: { ops: {}, triggers: {} } }).bare).not.toHaveProperty("icon")
  })
})

describe("channelCatalog", () => {
  it("describes every key of every channel's config", () => {
    expect(undescribed(channelCatalog({ ...itsaplan.channels, ...rocketchat.channels }))).toEqual([])
  })
})
