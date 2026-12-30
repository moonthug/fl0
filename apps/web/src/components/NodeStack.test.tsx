import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"
import { NodeStack } from "./NodeStack.tsx"

it("lists the Nodes in order, each joined to the next", () => {
  const html = renderToStaticMarkup(<NodeStack label="Failure path" nodes={[{ id: "a", label: "Open?", type: "decision" }, { id: "b", label: "Say so", type: "store" }]} />)

  expect(html.indexOf("Open?")).toBeLessThan(html.lastIndexOf("Say so"))
  expect(html.match(/data-joined/g)).toHaveLength(1)
})
