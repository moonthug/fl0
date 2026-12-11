import { createGithub, itsaplan, matrix, rocketchat } from "@fl0/adapters"
import { describe, expect, it } from "vitest"
import { outputCatalog } from "./catalog.ts"

const properties = (schema: unknown) => Object.keys((schema as { properties?: object }).properties ?? {})

describe("outputCatalog", () => {
  const github = createGithub({ repo: "acme/widgets", gh: async () => ({ exitCode: 1, stdout: "", stderr: "" }) })
  const catalog = outputCatalog({ github, itsaplan, matrix, rocketchat })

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

  it("describes the matrix ops and message.received payload", () => {
    expect(Object.keys(catalog.matrix!.ops).sort()).toEqual(["react", "readMessage", "reply", "sendMessage"])
    expect(properties(catalog.matrix!.ops.sendMessage)).toEqual(["eventId"])
    expect(properties(catalog.matrix!.ops.readMessage)).toEqual(["sender", "body", "mine", "threadRoot"])
    expect(properties(catalog.matrix!.triggers["message.received"])).toEqual([
      "room",
      "sender",
      "body",
      "eventId",
      "threadRoot",
      "replyTo",
    ])
  })

  it("describes the rocketchat ops and message.received payload", () => {
    expect(Object.keys(catalog.rocketchat!.ops).sort()).toEqual(["react", "readMessage", "reply", "sendMessage"])
    expect(properties(catalog.rocketchat!.ops.sendMessage)).toEqual(["msgId"])
    expect(properties(catalog.rocketchat!.ops.reply)).toEqual(["msgId"])
    expect(properties(catalog.rocketchat!.ops.react)).toEqual(["msgId"])
    expect(properties(catalog.rocketchat!.ops.readMessage)).toEqual(["sender", "body", "mine", "threadRoot"])
    expect(properties(catalog.rocketchat!.triggers["message.received"])).toEqual(["room", "sender", "body", "msgId", "threadRoot"])
  })

  it("carries each adapter's icon, and none for an adapter without one", () => {
    expect(catalog.github!.icon).toEqual(github.icon)
    expect(catalog.itsaplan!.icon).toEqual(itsaplan.icon)
    expect(catalog.matrix!.icon).toEqual(matrix.icon)
    expect(catalog.rocketchat!.icon).toEqual(rocketchat.icon)
    expect(catalog.github!.icon).toBeDefined()
    expect(outputCatalog({ bare: { ops: {}, triggers: {} } }).bare).not.toHaveProperty("icon")
  })
})
