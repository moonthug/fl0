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
})
