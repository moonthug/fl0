import { createGithub, itsaplan, matrix } from "@fl0/adapters"
import { describe, expect, it } from "vitest"
import { outputCatalog } from "./catalog.ts"

const properties = (schema: unknown) => Object.keys((schema as { properties?: object }).properties ?? {})

describe("outputCatalog", () => {
  const github = createGithub({ repo: "acme/widgets", gh: async () => ({ exitCode: 1, stdout: "", stderr: "" }) })
  const catalog = outputCatalog({ github, itsaplan, matrix })

  it("describes every op's output and trigger's payload as JSON Schema", () => {
    expect(Object.keys(catalog.github!.ops).sort()).toEqual(Object.keys(github.ops).sort())
    expect(properties(catalog.github!.ops.openPullRequest)).toEqual(["number", "url", "created"])
    expect(Object.keys(catalog.itsaplan!.triggers).sort()).toEqual(Object.keys(itsaplan.triggers).sort())
  })

  it("keeps nested objects, such as the issue an itsaplan op returns", () => {
    const issue = (catalog.itsaplan!.ops.moveIssue as { properties: { issue: unknown } }).properties.issue

    expect(properties(issue)).toContain("key")
  })

  it("describes the matrix ops and message.received payload", () => {
    expect(Object.keys(catalog.matrix!.ops).sort()).toEqual(["react", "reply", "sendMessage"])
    expect(properties(catalog.matrix!.ops.sendMessage)).toEqual(["eventId"])
    expect(properties(catalog.matrix!.triggers["message.received"])).toEqual(["room", "sender", "body", "eventId"])
  })
})
