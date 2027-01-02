// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { describe, expect, it, vi } from "vitest"
import type { Flow } from "@fl0/graph"
import { emptyFlow } from "../lib/draft.ts"
import { Inspector } from "./Inspector.tsx"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const flow: Flow = {
  ...emptyFlow(),
  nodes: [
    { id: "in", type: "script", label: "Inside", cmd: ["true"], x: 40, y: 40 },
    { id: "out", type: "script", label: "Outside", cmd: ["true"], x: 2000, y: 0 },
  ] as Flow["nodes"],
  notes: [{ id: "why", x: 0, y: 0, width: 660, height: 270, text: "## Why", color: "blue" }],
}

describe("the Inspector on a note", () => {
  it("offers six named colour chips, lists the Nodes it frames and gives its size", async () => {
    const host = document.createElement("div")
    const root = createRoot(host)
    const updateNote = vi.fn()
    const noop = () => {}
    await act(async () => root.render(<Inspector flow={flow} issues={[]} selection={{ kind: "note", id: "why" }} flowIds={[]} updateFlow={noop} updateNode={noop} updateEdge={noop} updateNote={updateNote} onSelect={noop} onClose={noop} />))

    expect(host.querySelector("h2")!.textContent).toBe("Note")
    const chips = [...host.querySelectorAll<HTMLButtonElement>("[data-chip]")]
    expect(chips.map(c => c.getAttribute("aria-label"))).toEqual(["Yellow", "Blue", "Green", "Red", "Purple", "Grey"])
    expect(chips[1]!.getAttribute("aria-pressed")).toBe("true")
    await act(async () => chips[3]!.click())
    expect(updateNote).toHaveBeenCalledWith("why", { color: "red" })
    expect(host.querySelector("[data-frames]")!.textContent).toContain("Inside")
    expect(host.querySelector("[data-frames]")!.textContent).not.toContain("Outside")
    expect(host.textContent).toContain("660 × 270")
    act(() => root.unmount())
  })
})
