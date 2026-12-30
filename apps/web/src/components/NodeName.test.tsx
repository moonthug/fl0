import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"
import type { Flow } from "@fl0/graph"
import { IssueText } from "./IssueText.tsx"
import { NodeText, nodeIn } from "./NodeName.tsx"

const flow = { nodes: [{ id: "build", type: "agent", label: "Build it" }], edges: [] } as unknown as Flow

const text = (html: string) => html.replace(/<[^>]+>/g, "")

it("shows the Node a reason opens with as its name", () => {
  const html = renderToStaticMarkup(<NodeText text="build: run budget spent" nodeOf={nodeIn(flow)} />)

  expect(html).toContain("data-node-name")
  expect(text(html)).toBe("Build it: run budget spent")
})

it("leaves a reason that opens with any other word as it is", () => {
  expect(renderToStaticMarkup(<NodeText text="error: no such file" nodeOf={nodeIn(flow)} />)).toBe("error: no such file")
})

it("names the Node an issue is about once, then the field", () => {
  const html = renderToStaticMarkup(<IssueText flow={flow} issue={{ path: "nodes.build.each", message: "build: only works with each" }} />)

  expect(html.match(/data-node-name/g)).toHaveLength(1)
  expect(text(html)).toBe("Build it each only works with each")
})
