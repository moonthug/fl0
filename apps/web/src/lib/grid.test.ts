import { describe, expect, it } from "vitest"
import { emptyFlow, moveNode, newNode } from "./draft.ts"
import { altHeld, dropPosition, GRID, loadSnap, saveSnap, snap, snapping } from "./grid.ts"

function memoryStorage(): Storage {
  const items = new Map<string, string>()
  return {
    get length() { return items.size },
    clear: () => items.clear(),
    getItem: k => items.get(k) ?? null,
    key: i => [...items.keys()][i] ?? null,
    removeItem: k => void items.delete(k),
    setItem: (k, v) => void items.set(k, String(v)),
  }
}

const throwing = { getItem: () => { throw new Error("denied") }, setItem: () => { throw new Error("denied") } } as unknown as Storage

describe("snap", () => {
  it("is a 16px grid", () => expect(GRID).toBe(16))

  it("rounds to the nearest multiple of 16", () => {
    expect(snap(7)).toBe(0)
    expect(snap(9)).toBe(16)
    expect(snap(100)).toBe(96)
    expect(snap(-9)).toBe(-16)
    expect(snap(-7)).toBe(0)
  })

  it("rounds halfway values up, as Math.round does", () => {
    expect(snap(8)).toBe(16)
    expect(snap(-8)).toBe(0)
  })

  it("leaves values on the grid alone", () => {
    for (const v of [0, 16, 160, -32]) expect(snap(v)).toBe(v)
  })
})

describe("the snap preference", () => {
  it("is on until turned off", () => expect(loadSnap(memoryStorage())).toBe(true))

  it("stays off after a reload", () => {
    const storage = memoryStorage()
    saveSnap(false, storage)
    expect(loadSnap(storage)).toBe(false)
    saveSnap(true, storage)
    expect(loadSnap(storage)).toBe(true)
  })

  it("is on when the browser refuses storage", () => {
    expect(loadSnap(throwing)).toBe(true)
    expect(() => saveSnap(false, throwing)).not.toThrow()
  })
})

describe("holding Alt", () => {
  const down = { type: "keydown", key: "Alt" }
  const up = { type: "keyup", key: "Alt" }

  it("is held from Alt down until Alt up", () => {
    expect(altHeld(false, down)).toBe(true)
    expect(altHeld(true, up)).toBe(false)
  })

  it("is let go when the window loses focus, since an Alt-Tab away never sends its keyup", () => {
    expect(altHeld(true, { type: "blur" })).toBe(false)
  })

  it("ignores other keys", () => {
    expect(altHeld(true, { type: "keyup", key: "Shift" })).toBe(true)
    expect(altHeld(false, { type: "keydown", key: "a" })).toBe(false)
  })
})

describe("snapping", () => {
  it("is on with the toggle on and Alt up", () => expect(snapping(true, false)).toBe(true))
  it("is off while Alt is held, so a drag places freely", () => expect(snapping(true, true)).toBe(false))
  it("is off whenever the toggle is off", () => {
    expect(snapping(false, false)).toBe(false)
    expect(snapping(false, true)).toBe(false)
  })
})

describe("a dragged node", () => {
  const flow = { ...emptyFlow([]), nodes: [newNode(emptyFlow([]), "agent", 0, 0)] }
  const id = flow.nodes[0]!.id

  it("is saved at a multiple of 16 while snapping", () => {
    const { x, y } = dropPosition({ x: 101.4, y: 57.9 }, true)
    const node = moveNode(flow, id, x, y).nodes[0]!
    expect([node.x % 16, node.y % 16]).toEqual([0, 0])
    expect(node).toMatchObject({ x: 96, y: 64 })
  })

  it("is saved where it was let go, to the pixel, while placing freely", () => {
    const { x, y } = dropPosition({ x: 101.4, y: 57.9 }, false)
    expect(moveNode(flow, id, x, y).nodes[0]).toMatchObject({ x: 101, y: 58 })
  })
})
