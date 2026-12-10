import { describe, expect, it } from "vitest"
import { LOOP_DROP, LOOP_REACH, loopPath } from "./loopPath.ts"

describe("loopPath", () => {
  // A 192×72 node at (300, 100): handles at its vertical middle, right and left.
  const source = { x: 492, y: 136 }
  const target = { x: 300, y: 136 }
  const bottom = 172

  it("puts the label below the node, centred between its sides", () => {
    const { labelX, labelY } = loopPath(source, target, bottom)

    expect(labelY).toBe(bottom + LOOP_DROP)
    expect(labelX).toBe(396)
  })

  it("leaves the right handle, passes under the node and enters the left handle", () => {
    expect(loopPath(source, target, bottom).path).toBe(
      `M 492 136 H ${492 + LOOP_REACH} V ${bottom + LOOP_DROP} H ${300 - LOOP_REACH} V 136 H 300`,
    )
  })
})
