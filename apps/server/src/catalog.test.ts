import { createGithub, itsaplan, rocketchat } from "@fl0/adapters"
import { describe, expect, it } from "vitest"
import { channelCatalog, outputCatalog } from "./catalog.ts"

const properties = (schema: unknown) => Object.keys((schema as { properties?: object }).properties ?? {})

type Described = { properties?: Record<string, { description?: string }> }

// Each key's name, as schema.key, when it has no description for the canvas to show.
const undescribed = (schemas: Record<string, unknown>) => Object.entries(schemas).flatMap(([name, schema]) =>
  Object.entries((schema as Described).properties ?? {}).filter(([, p]) => !p.description?.trim()).map(([key]) => `${name}.${key}`))

describe("outputCatalog", () => {
  const github = createGithub({ repo: "acme/widgets", gh: async () => ({ exitCode: 1, stdout: "", stderr: "" }) })
  const catalog = outputCatalog({ github, itsaplan, rocketchat })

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
    expect(properties(catalog.github!.opInputs!.openPullRequest)).toEqual(["repo", "head", "base", "title", "body", "draft", "update"])
    expect(properties(catalog.itsaplan!.triggerConfigs!["issue.queue"])).toEqual(["project", "intervalSec", "state", "delegate", "type", "concurrency"])
  })

  it.each(["github", "itsaplan", "rocketchat"])("gives every key of every %s op input and trigger config a description", id => {
    expect(undescribed(catalog[id]!.opInputs!)).toEqual([])
    expect(undescribed(catalog[id]!.triggerConfigs!)).toEqual([])
  })

  // A key typed as text shows its first example, or else its default, as a placeholder; true/false and enums are picked from a list.
  it.each(["github", "itsaplan", "rocketchat"])("gives every free-text key of every %s op input and trigger config an example or a default", id => {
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
