import { describe, expect, it } from "vitest"
import { channelTypes, toggleChannel } from "./channels.ts"

describe("toggleChannel", () => {
  const ui = { type: "ui" }
  const rocketchat = { type: "rocketchat", room: "{{trigger.room}}" }

  it("adds a ticked channel type with no config", () => {
    expect(toggleChannel([ui], "rocketchat", true)).toEqual([ui, { type: "rocketchat" }])
  })

  it("drops an unticked channel type with its config", () => {
    expect(toggleChannel([ui, rocketchat], "rocketchat", false)).toEqual([ui])
  })

  it("keeps the last channel ticked", () => {
    expect(toggleChannel([rocketchat], "rocketchat", false)).toEqual([rocketchat])
  })

  it("leaves a type already there alone", () => {
    expect(toggleChannel([ui, rocketchat], "rocketchat", true)).toEqual([ui, rocketchat])
  })
})

describe("channelTypes", () => {
  it("lists the server's channel types, then any the node names that the server doesn't know", () => {
    expect(channelTypes({ ui: {}, rocketchat: {} }, [{ type: "telegram" }])).toEqual(["ui", "rocketchat", "telegram"])
    expect(channelTypes(undefined, [{ type: "ui" }])).toEqual(["ui"])
  })
})
