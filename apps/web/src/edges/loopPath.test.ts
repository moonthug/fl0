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
    expect(loopPath(source, target, bottom, 0).path).toBe(
      `M 492 136 L ${492 + LOOP_REACH} 136 L ${492 + LOOP_REACH} ${bottom + LOOP_DROP} L ${300 - LOOP_REACH} ${bottom + LOOP_DROP} L ${300 - LOOP_REACH} 136 L 300 136`,
    )
  })

  it("rounds its four corners at 10px, as every other Edge's are", () => {
    expect(loopPath(source, target, bottom).path).toBe(
      "M 492 136 L 506 136 Q 516 136 516 146 L 516 198 Q 516 208 506 208 L 286 208 Q 276 208 276 198 L 276 146 Q 276 136 286 136 L 300 136",
    )
  })
})
