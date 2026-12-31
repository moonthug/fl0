// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { QueueAnswer } from "../lib/api.ts"
import { TriggerQueue } from "./TriggerQueue.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const flowQueue = vi.fn<(id: string, node?: string) => Promise<QueueAnswer>>()
vi.mock("../lib/api.ts", () => ({ api: { flowQueue: (id: string, node?: string) => flowQueue(id, node) } }))

const browse = (key: string) => `https://plan.example.com/browse/${key}`
const queue: QueueAnswer = {
  queue: {
    ready: [
      { key: "PROJ-21", title: "Rate-limit the search API", url: browse("PROJ-21") },
      { key: "PROJ-16", title: "Add an Export button", url: browse("PROJ-16"), stacksOn: { key: "PROJ-15", url: browse("PROJ-15"), pr: 216, prUrl: "https://github.com/acme/widgets/pull/216" } },
    ],
    skipped: [
      { key: "PROJ-18", title: "Import orders", url: browse("PROJ-18"), hold: { kind: "blocked", by: [{ key: "PROJ-17", url: browse("PROJ-17") }, { key: "PROJ-16", url: browse("PROJ-16") }] } },
      { key: "PROJ-19", title: "Schedule exports", hold: { kind: "blocked", by: [] } },
      { key: "PROJ-20", title: "Old idea", hold: { kind: "label", label: "parked" } },
    ],
  },
}

let host: HTMLElement
let unmount = () => {}
const render = async (nodeId = "trigger") => {
  const root = createRoot(host)
  await act(async () => root.render(<TriggerQueue flowId="ticket-to-pr" nodeId={nodeId} />))
  unmount = () => act(() => root.unmount())
}
beforeEach(() => {
  flowQueue.mockReset()
  host = document.createElement("div")
  document.body.append(host)
})
afterEach(() => { unmount(); host.remove() })

const section = (name: string) => host.querySelector(`[aria-label="${name}"]`) as HTMLElement
const rows = (name: string) => [...section(name).querySelectorAll("li")]
const link = (within: Element, text: string) => [...within.querySelectorAll("a")].find(a => a.textContent === text)?.getAttribute("href")

describe("a queue trigger's panel", () => {
  it("lists the next tickets in the order the watcher takes them, each key linked to its ticket", async () => {
    flowQueue.mockResolvedValue(queue)
    await render()

    expect(flowQueue).toHaveBeenCalledWith("ticket-to-pr", "trigger")
    expect(host.textContent).toContain("Ticket queue")
    expect(rows("Next").map(r => r.querySelector("a")?.textContent)).toEqual(["PROJ-21", "PROJ-16"])
    expect(rows("Next")[0]!.textContent).toContain("Rate-limit the search API")
    expect(link(rows("Next")[0]!, "PROJ-21")).toBe(browse("PROJ-21"))
  })

  it("badges a ticket that stacks ⤴ with its blocker linked to the ticket and #pr linked to the PR", async () => {
    flowQueue.mockResolvedValue(queue)
    await render()

    const badge = rows("Next")[1]!.querySelector(".badge") as HTMLElement
    expect(badge.textContent).toBe("⤴ PROJ-15 #216")
    expect(link(badge, "PROJ-15")).toBe(browse("PROJ-15"))
    expect(link(badge, "#216")).toBe("https://github.com/acme/widgets/pull/216")
    expect(rows("Next")[0]!.querySelector(".badge")).toBeNull()
  })

  it("shows held tickets as 🔒 with what holds them, one line each", async () => {
    flowQueue.mockResolvedValue(queue)
    await render()

    const [blocked, unread, parked] = rows("Held")
    expect(blocked!.textContent).toBe("🔒PROJ-18by PROJ-17, PROJ-16")
    expect(link(blocked!, "PROJ-17")).toBe(browse("PROJ-17"))
    expect(link(blocked!, "PROJ-16")).toBe(browse("PROJ-16"))
    expect(unread!.textContent).toBe("🔒PROJ-19board unread")
    expect(parked!.textContent).toBe("🔒PROJ-20parked")
  })

  it("says in one line when the board can't be read, under its header", async () => {
    flowQueue.mockResolvedValue({ error: "itsaplan get_project failed (401)" })
    await render()

    expect(host.textContent).toContain("Ticket queue")
    const line = host.querySelector('[role="status"]') as HTMLElement
    expect(line.textContent).toContain("board unread")
    expect(line.title).toContain("401")
    expect(section("Next")).toBeNull()
  })

  it("renders nothing for a Flow without a queue trigger", async () => {
    flowQueue.mockResolvedValue({ queue: null })
    await render()

    expect(host.innerHTML).toBe("")
  })

  it("reads the queue again on ↻", async () => {
    flowQueue.mockResolvedValue(queue)
    await render()
    flowQueue.mockResolvedValue({ queue: { ready: [{ key: "PROJ-22", title: "New" }], skipped: [] } })
    await act(async () => (host.querySelector('[aria-label="Refresh queue"]') as HTMLElement).click())

    expect(flowQueue).toHaveBeenCalledTimes(2)
    expect(rows("Next").map(r => r.textContent)).toEqual(["1PROJ-22New"])
    expect(section("Held")).toBeNull()
  })
})
