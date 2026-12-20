import { describe, expect, it } from "vitest"
import { strictSchema, withoutNulls } from "./strict-schema.ts"

// The output schema of fl0-ticket-to-pr's reviewers: `file` and `line` are optional.
const review = {
  type: "object",
  required: ["approved", "findings", "summary"],
  properties: {
    approved: { type: "boolean" },
    findings: {
      type: "array",
      items: { type: "object", required: ["body"], properties: { file: { type: "string" }, line: { type: "integer" }, body: { type: "string" } } },
    },
    summary: { type: "string" },
  },
}

describe("strictSchema", () => {
  it("closes every object and requires every property, an optional one as nullable", () => {
    expect(strictSchema(review)).toEqual({
      type: "object",
      additionalProperties: false,
      required: ["approved", "findings", "summary"],
      properties: {
        approved: { type: "boolean" },
        findings: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["file", "line", "body"],
            properties: { file: { type: ["string", "null"] }, line: { type: ["integer", "null"] }, body: { type: "string" } },
          },
        },
        summary: { type: "string" },
      },
    })
  })

  it("makes an optional property nullable whatever its type is written as", () => {
    const schema = {
      type: "object",
      properties: { kinds: { type: ["string", "number"] }, maybe: { type: ["string", "null"] }, pick: { enum: ["a", "b"] }, either: { anyOf: [{ type: "string" }, { type: "number" }] } },
    }

    expect(strictSchema(schema).properties).toEqual({
      kinds: { type: ["string", "number", "null"] },
      maybe: { type: ["string", "null"] },
      pick: { anyOf: [{ enum: ["a", "b"] }, { type: "null" }] },
      either: { anyOf: [{ type: "string" }, { type: "number" }, { type: "null" }] },
    })
  })

  it("reaches objects inside anyOf, $defs and arrays of arrays", () => {
    const inner = { type: "object", properties: { a: { type: "string" } } }
    const strict = strictSchema({ type: "object", required: ["x", "y"], properties: { x: { anyOf: [inner, { type: "null" }] }, y: { type: "array", items: { type: "array", items: inner } } }, $defs: { d: inner } })

    const closed = { type: "object", additionalProperties: false, required: ["a"], properties: { a: { type: ["string", "null"] } } }
    expect(strict.properties.x).toEqual({ anyOf: [closed, { type: "null" }] })
    expect(strict.properties.y.items.items).toEqual(closed)
    expect(strict.$defs.d).toEqual(closed)
  })

  it("leaves the schema it was given as it was", () => {
    const copy = structuredClone(review)
    strictSchema(review)

    expect(review).toEqual(copy)
  })
})

describe("withoutNulls", () => {
  it("drops the nulls strict mode put in optional fields, so later Nodes see the shape they asked for", () => {
    const answer = { approved: false, summary: "s", findings: [{ file: null, line: null, body: "general" }, { file: "a.ts", line: 3, body: "here" }] }

    expect(withoutNulls(answer, review)).toEqual({ approved: false, summary: "s", findings: [{ body: "general" }, { file: "a.ts", line: 3, body: "here" }] })
  })

  it("keeps a null the schema itself allows in a required field", () => {
    const schema = { type: "object", required: ["a"], properties: { a: { type: ["string", "null"] }, b: { type: "string" } } }

    expect(withoutNulls({ a: null, b: null }, schema)).toEqual({ a: null })
  })
})
