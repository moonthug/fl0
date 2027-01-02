import { renderToStaticMarkup } from "react-dom/server"
import type { FlowNode } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import { draftNode } from "../lib/draft.ts"
import { UndoBadge } from "./UndoBadge.tsx"

const store = { ...draftNode("store"), adapter: "github", op: "openPullRequest" } as FlowNode
const withUndo = { ...store, undo: { op: "closePullRequest", args: {} } } as FlowNode
const badge = (node: FlowNode) => renderToStaticMarkup(<UndoBadge node={node} />)

describe("UndoBadge", () => {
  it("marks only a store Node that has an undo", () => {
    expect(badge(store)).toBe("")
    expect(badge(draftNode("agent"))).toBe("")
    expect(badge(withUndo)).toContain("Undo")
  })

  it("names the undo op in its tooltip", () => {
    expect(badge(withUndo)).toMatch(/title="Undo: closePullRequest"/)
    expect(badge(withUndo)).toMatch(/aria-label="Undo: closePullRequest"/)
  })

  it("sits on the left corner as a store-blue pill, clear of a Run's status on the right", () => {
    expect(badge(withUndo)).toMatch(/class="undo-near [^"]*-top-2 left-2[^"]*rounded-full bg-node-store/)
  })

  it("keeps a ↶ disc for when the canvas is zoomed out, rather than being hidden like the Resume badge", () => {
    expect(badge(withUndo)).toMatch(/class="undo-far [^"]*rounded-full bg-node-store[^"]*ring-base-100[^"]*">↶</)
    expect(badge(withUndo)).not.toContain("resume-badge")
  })
})
