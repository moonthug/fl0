import { describe, expect, it } from "vitest"
import { channelTypes, toggleChannel } from "./channels.ts"

describe("toggleChannel", () => {
  const ui = { type: "ui" }
  const matrix = { type: "matrix", room: "{{trigger.room}}" }

  it("adds a ticked channel type with no config", () => {
    expect(toggleChannel([ui], "matrix", true)).toEqual([ui, { type: "matrix" }])
  })

  it("drops an unticked channel type with its config", () => {
    expect(toggleChannel([ui, matrix], "matrix", false)).toEqual([ui])
  })

  it("keeps the last channel ticked", () => {
    expect(toggleChannel([matrix], "matrix", false)).toEqual([matrix])
  })

  it("leaves a type already there alone", () => {
    expect(toggleChannel([ui, matrix], "matrix", true)).toEqual([ui, matrix])
  })
})

describe("channelTypes", () => {
  it("lists the server's channel types, then any the node names that the server doesn't know", () => {
    expect(channelTypes({ ui: {}, matrix: {} }, [{ type: "telegram" }])).toEqual(["ui", "matrix", "telegram"])
    expect(channelTypes(undefined, [{ type: "ui" }])).toEqual(["ui"])
  })
})
