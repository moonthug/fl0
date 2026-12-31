import { renderToStaticMarkup } from "react-dom/server"
import type { FlowNode } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import type { FlowSummary } from "../lib/api.ts"
import { draftNode } from "../lib/draft.ts"
import { ResumingProvider } from "../lib/resuming.tsx"
import { ResumeBadge } from "./ResumeBadge.tsx"

const subflow = { ...draftNode("subflow"), flow: "child" } as FlowNode
const child = (resuming?: string[]): FlowSummary => ({ id: "child", name: "Child", ok: true, enabled: true, ...(resuming && { resuming }) })
const badge = (node: FlowNode, resuming?: string[]) => renderToStaticMarkup(<ResumingProvider flows={[child(resuming)]}><ResumeBadge node={node} /></ResumingProvider>)

describe("ResumeBadge", () => {
  it("marks an agent that resumes its session, and no other", () => {
    expect(badge({ ...draftNode("agent"), session: "resume" } as FlowNode)).toContain("Resume")
    expect(badge(draftNode("agent"))).toBe("")
    expect(badge(draftNode("script"))).toBe("")
  })

  it("sits on the left corner, clear of a Run's status on the right", () => {
    expect(badge({ ...draftNode("agent"), session: "resume" } as FlowNode)).toMatch(/class="[^"]*-top-2 left-2/)
  })

  it("marks a subflow whose Flow has such an agent, named in its title, with a count past one", () => {
    expect(badge(subflow, ["Build"])).toMatch(/title="[^"]*: Build".*Resume<\/span>/)
    expect(badge(subflow, ["Build", "Fix"])).toMatch(/title="[^"]*: Build, Fix".*Resume ×2/)
    expect(badge(subflow)).toBe("")
  })
})
