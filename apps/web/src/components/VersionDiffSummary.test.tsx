// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import { diffFlows, type Flow } from "@fl0/graph"
import { bugFix } from "../lib/versions.fixtures.ts"
import { VersionDiffSummary } from "./VersionDiffSummary.tsx"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock("../lib/api.ts", () => ({ api: { catalog: () => new Promise(() => {}) } }))

let host: HTMLDivElement
let unmount = () => {}
afterEach(() => unmount())

async function mount(before: Flow, after: Flow) {
  host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(<VersionDiffSummary diff={diffFlows(before, after)} before={before} after={after} beforeLabel="v1" afterLabel="v2" />))
  unmount = () => { act(() => root.unmount()); host.remove() }
}

describe("VersionDiffSummary", () => {
  it("lists a policy text change in the change table, with its text diff", async () => {
    const guard = (word: string) => bugFix({ policy: { ...bugFix().policy, guard: [`^(?!.*(${word}|alpha|bravo|charlie|delta|echo|foxtrot|golf|hotel|india|juliet|kilo|lima)).*$`] } })
    await mount(guard("deploy"), guard("release"))
    const table = host.querySelector('table[aria-label="Change table"]')!
    const row = [...table.querySelectorAll("tbody tr")].find(r => r.textContent?.includes("guard"))!

    expect(row.textContent).toContain("policy")
    act(() => { row.querySelector("button")!.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(table.querySelector('[data-op="add"] mark')?.textContent).toContain("release")
  })

  it("counts moved Nodes and moved notes apart in the moved line", async () => {
    const note = { id: "why", x: 0, y: 0, width: 300, height: 200, text: "Why." }
    const moved = bugFix().nodes.map(n => (n.id === "lint" ? { ...n, x: n.x + 40 } : n))
    await mount(bugFix({ notes: [note] }), bugFix({ nodes: moved, notes: [{ ...note, x: 80 }] }))

    expect(host.textContent).toContain("1 Node and 1 note moved (layout)")
  })

  it("says a note moved when only a note moved or was resized, and counts no Node", async () => {
    const note = { id: "why", x: 0, y: 0, width: 300, height: 200, text: "Why." }
    await mount(bugFix({ notes: [note] }), bugFix({ notes: [{ ...note, width: 360 }] }))

    expect(host.textContent).toContain("1 note moved (layout)")
    expect(host.textContent).not.toContain("Node moved")
  })

  it("counts the notes added, removed and changed in a Notes card, and lists each in the change table with a changed note's text diff", async () => {
    const note = (id: string, text: string) => ({ id, x: 0, y: 0, width: 300, height: 200, text })
    await mount(
      bugFix({ notes: [note("budget", "Budget kept **low** on purpose."), note("gone", "Old idea.")] }),
      bugFix({ notes: [note("budget", "Budget kept **high** now."), note("fresh", "New idea.")] }),
    )
    const card = [...host.querySelectorAll('[aria-label="Summary"] > div')].find(c => c.firstElementChild?.textContent === "Notes")!
    const table = host.querySelector('table[aria-label="Change table"]')!
    const rows = [...table.querySelectorAll("tbody tr")]
    const rowOf = (id: string) => rows.find(r => r.textContent?.includes(`note ${id}`))!

    expect(card.textContent).toBe("Notes+1−1~1")
    expect(rowOf("fresh").querySelector('[aria-label="added"]')).not.toBeNull()
    expect(rowOf("fresh").textContent).toContain("New idea.")
    expect(rowOf("gone").querySelector('[aria-label="removed"]')).not.toBeNull()
    expect(rowOf("budget").textContent).toContain("text")
    act(() => { rowOf("budget").querySelector("button")!.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(table.querySelector('[data-op="add"] mark')?.textContent).toContain("high")
  })

  it("shows the Notes card as unchanged when no note changed", async () => {
    await mount(bugFix(), bugFix())
    const card = [...host.querySelectorAll('[aria-label="Summary"] > div')].find(c => c.firstElementChild?.textContent === "Notes")!

    expect(card.textContent).toBe("Notesunchanged")
  })
})
