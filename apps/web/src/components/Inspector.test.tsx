import { renderToStaticMarkup } from "react-dom/server"
import { NO_ERROR_PORT, validateFlow, type Flow } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import { emptyFlow } from "../lib/draft.ts"
import { Inspector } from "./Inspector.tsx"

const flow: Flow = {
  ...emptyFlow(),
  nodes: [
    { id: "d", type: "decision", label: "D", mode: "expr", expr: "true", x: 0, y: 0 },
    { id: "s", type: "script", label: "S", cmd: ["true"], x: 300, y: 0 },
  ] as Flow["nodes"],
  edges: [{ id: "d-s", from: { node: "d", port: "no" }, to: { node: "s", port: "in" } }],
}

const noop = () => {}
const markup = renderToStaticMarkup(
  <Inspector flow={flow} issues={[]} selection={{ kind: "edge", id: "d-s" }} flowIds={[]} updateFlow={noop} updateNode={noop} updateEdge={noop} onSelect={noop} onClose={noop} />,
)

describe("Inspector on an edge", () => {
  it("shows the port it leaves from, as text", () => {
    expect(markup.replace(/<[^>]+>/g, "")).toContain("leaves from: no")
  })

  it("offers no field to change its port or its on", () => {
    expect(markup).not.toMatch(/>\s*port\s*</)
    expect(markup).not.toMatch(/>\s*on\s*</)
  })
})

describe("Inspector on an edge whose port the upgrade guessed", () => {
  const guessed: Flow = { ...flow, edges: [{ id: "d-s", from: { node: "d", port: "yes" }, to: { node: "s", port: "in" }, guessed: true }] }
  const html = renderToStaticMarkup(
    <Inspector flow={guessed} issues={[]} selection={{ kind: "edge", id: "d-s" }} flowIds={[]} updateFlow={noop} updateNode={noop} updateEdge={noop} onSelect={noop} onClose={noop} />,
  )

  it("says the port is a guess, read-only, with no control to change it", () => {
    expect(html.replace(/<[^>]+>/g, "")).toContain("leaves from: yes (guessed)")
    expect(html).not.toMatch(/<button[^>]*>\s*(yes|no)\s*<\/button>/)
    expect(html).not.toMatch(/Leaves from (yes|no)/)
    expect(html).not.toMatch(/>\s*port\s*</)
  })
})

describe("Inspector on a node's old failure edge", () => {
  const raw = { ...flow, edges: [{ id: "d-s", from: { node: "s", port: "out" }, to: { node: "d", port: "in" }, on: "failure" }] } as unknown as Flow
  const result = validateFlow(raw)
  const issues = result.ok ? [] : result.issues
  const html = renderToStaticMarkup(
    <Inspector flow={raw} issues={issues} selection={{ kind: "edge", id: "d-s" }} flowIds={[]} updateFlow={noop} updateNode={noop} updateEdge={noop} onSelect={noop} onClose={noop} />,
  )

  it("says why validation refuses it", () => {
    expect(issues.some(i => i.path === "edges.d-s.on")).toBe(true)
    expect(html.replaceAll("&#x27;", "'")).toContain(NO_ERROR_PORT)
  })
})

describe("Inspector with nothing selected", () => {
  const html = renderToStaticMarkup(
    <Inspector flow={flow} issues={[]} flowIds={[]} updateFlow={noop} updateNode={noop} updateEdge={noop} onSelect={noop} onClose={noop} />,
  )

  it("offers the Flow's settings and its last runs as tabs, settings first", () => {
    expect([...html.matchAll(/role="tab"[^>]*>([^<]+)</g)].map(m => m[1])).toEqual(["Config", "Last run"])
    expect(html).toMatch(/aria-selected="true"[^>]*>Config</)
    expect(html).toContain("Policy")
  })
})

describe("Inspector on a draft opened from an old version", () => {
  const live: Flow = { ...flow, id: "bug-fix", version: 7 }
  const text = (restoredFrom?: { version: number; hash: string | null }) => renderToStaticMarkup(
    <Inspector flow={live} issues={[]} flowIds={[]} restoredFrom={restoredFrom} updateFlow={noop} updateNode={noop} updateEdge={noop} onSelect={noop} onClose={noop} />,
  ).replace(/<[^>]+>/g, "")

  it("says which version the draft came from and which the live file is", () => {
    expect(text({ version: 6, hash: null })).toContain("Draft from v6 · live file is v7")
  })

  it("says the version otherwise", () => {
    expect(text()).toContain("Version 7 · select a node or edge")
  })
})
