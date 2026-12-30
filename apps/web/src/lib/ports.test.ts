import { describe, expect, it } from "vitest"
import { drawnPort, handleClass, NO_TOP, noSide, portOfHandle, usedPorts } from "./ports.ts"

describe("noSide", () => {
  it("uses the top when the target's centre is above", () => {
    expect(noSide(100, 40)).toBe("top")
  })

  it("uses the bottom when the target is below or level", () => {
    expect(noSide(100, 200)).toBe("bottom")
    expect(noSide(100, 100)).toBe("bottom")
  })
})

describe("portOfHandle", () => {
  it("reads the decision's top no handle as the no port", () => {
    expect(portOfHandle(NO_TOP)).toBe("no")
  })

  it("reads every other port handle as its own id", () => {
    for (const id of ["no", "yes", "pass", "fail", "answered", "timeout", "out"]) expect(portOfHandle(id)).toBe(id)
  })

  it("reads no port from the loop handle or none", () => {
    expect(portOfHandle("loop-out")).toBeUndefined()
    expect(portOfHandle(null)).toBeUndefined()
  })
})

describe("handleClass", () => {
  it("names a full class per kind", () => {
    expect(handleClass("out")).toBe("handle-out")
    expect(handleClass("branch")).toBe("handle-branch")
    expect(handleClass("timeout")).toBe("handle-timeout")
  })
})

describe("drawnPort", () => {
  const flow = {
    nodes: [
      { id: "a", type: "agent" },
      { id: "g", type: "gate" },
    ],
  } as Parameters<typeof drawnPort>[1]

  it("is the edge's port when its source has it", () => {
    expect(drawnPort({ from: "g", port: "fail" }, flow)).toBe("fail")
  })

  it("falls back to the source's default port when the source has no such port", () => {
    expect(drawnPort({ from: "a", port: "pass" }, flow)).toBe("out")
  })

  it("fills in the default for an edge with no port", () => {
    expect(drawnPort({ from: "g" }, flow)).toBe("pass")
  })
})

describe("usedPorts", () => {
  it("counts the no port used from either of its handles", () => {
    expect(usedPorts({ type: "decision" }, [NO_TOP])).toEqual(new Set(["no"]))
    expect(usedPorts({ type: "decision" }, ["no", "yes"])).toEqual(new Set(["no", "yes"]))
  })

  it("counts a back edge leaving underneath as using the first port", () => {
    expect(usedPorts({ type: "gate" }, ["loop-out"])).toEqual(new Set(["pass"]))
  })

  it("is empty with no edges", () => expect(usedPorts({ type: "human" }, [])).toEqual(new Set()))
})
