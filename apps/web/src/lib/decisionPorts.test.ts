import { describe, expect, it } from "vitest"
import { NO_BOTTOM, NO_TOP, YES, edgeForHandle, isNoEdge, noSide } from "./decisionPorts.ts"

const edge = (fields: { when?: string; label?: string; port?: string }) => ({ id: "e", from: "d", to: "t", ...fields })

describe("isNoEdge", () => {
  it.each(["output = false", "output=false", "  output   =  false ", "not output", "not  output", "$not(output)", "$not( output )"])(
    "counts when %j as no",
    when => expect(isNoEdge(edge({ when }))).toBe(true),
  )

  it.each(["no", "NO", " No "])("counts label %j with no when as no", label => {
    expect(isNoEdge(edge({ label }))).toBe(true)
  })

  it("goes by port over when", () => {
    expect(isNoEdge(edge({ port: "no", when: "output = true" }))).toBe(true)
    expect(isNoEdge(edge({ port: "yes", when: "output = false" }))).toBe(false)
  })

  it("goes by when over the label", () => {
    expect(isNoEdge(edge({ when: "output = true", label: "no" }))).toBe(false)
  })

  it.each([
    edge({ label: "nope" }),
    edge({ when: "output.exitCode != 0" }),
    edge({ when: "output = true", label: "yes" }),
    edge({ when: "notoutput" }),
    edge({ when: "$ not(output)" }),
    edge({}),
  ])("does not count %j", e => expect(isNoEdge(e)).toBe(false))
})

describe("noSide", () => {
  it("uses the top when the target's centre is above", () => {
    expect(noSide(100, 40)).toBe("top")
  })

  it("uses the bottom when the target is below or level", () => {
    expect(noSide(100, 200)).toBe("bottom")
    expect(noSide(100, 100)).toBe("bottom")
  })
})

describe("edgeForHandle", () => {
  it("makes a no edge from either no port", () => {
    expect(edgeForHandle(NO_BOTTOM)).toEqual({ port: "no", when: "output = false", label: "no" })
    expect(edgeForHandle(NO_TOP)).toEqual({ port: "no", when: "output = false", label: "no" })
  })

  it("makes a yes edge from the yes port", () => {
    expect(edgeForHandle(YES)).toEqual({ port: "yes", when: "output = true", label: "yes" })
  })

  it("adds nothing for other handles", () => {
    expect(edgeForHandle(null)).toEqual({})
    expect(edgeForHandle("loop-out")).toEqual({})
  })
})
