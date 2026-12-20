// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { LogEntry } from "../lib/logs.ts"
import type { LogsFilter } from "../lib/route.ts"
import { LogsPage } from "./LogsPage.tsx"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const entries: LogEntry[] = [
  { kind: "run", at: 3, run: { id: "a1b2c3d4e5", flowId: "ticket-to-pr", status: "failed", subject: "PROJ-12 Retry uploads", startedAt: "2026-12-19T08:12:42Z", durationMs: 711000, costUsd: 5.55, quiet: false }, nodes: [
    { nodeId: "triage", label: "Triage", type: "agent", state: "finished", durationMs: 68000, costUsd: 0.68, attempts: 1, port: "out" },
    { nodeId: "code-review", label: "Code review", type: "agent", state: "failed", durationMs: 122000, costUsd: 0.77, attempts: 3, reason: "out of tries: still asks for a test", output: "the last message", truncated: true },
  ] },
  { kind: "watcher", at: 2, line: { at: 2, level: "warn", kind: "queue-skip", flowId: "ticket-to-pr", trigger: "tracker", ticket: "PROJ-44", message: "ticket-to-pr: queue skipped PROJ-44: blocked by an open ticket" } },
  { kind: "run", at: 1, run: { id: "cron1", flowId: "pick-next", status: "succeeded", subject: "cron */15 * * * *", startedAt: "2026-12-19T08:00:00Z", durationMs: 400, costUsd: 0, quiet: true }, nodes: [{ nodeId: "pick", label: "Pick", type: "script", state: "finished", costUsd: 0, attempts: 1, port: "out" }] },
]

// Stands in for /ws/logs: the test sends what the server would.
class FakeSocket {
  static all: FakeSocket[] = []
  onmessage?: (m: { data: string }) => void
  closed = false
  constructor(readonly url: string) {
    FakeSocket.all.push(this)
  }
  close() {
    this.closed = true
  }
  send(entries: LogEntry[]) {
    this.onmessage?.({ data: JSON.stringify({ entries }) })
  }
}

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
let fetched: string[]
let onFilter: ReturnType<typeof vi.fn<(f: LogsFilter) => void>>

beforeEach(() => {
  fetched = []
  onFilter = vi.fn()
  FakeSocket.all = []
  vi.stubGlobal("WebSocket", FakeSocket)
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    fetched.push(url)
    const body = url.includes("/output") ? { output: "the whole output" } : url.startsWith("/api/flows") ? [] : { entries }
    return new Response(JSON.stringify(body))
  }))
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

async function render(filter: LogsFilter) {
  await act(async () => root.render(<LogsPage filter={filter} onFilter={onFilter} nav={null} />))
  await act(async () => {})
}

const click = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })))

describe("LogsPage", () => {
  it("groups lines by Run, newest first, with watcher lines and a quiet Run on one line", async () => {
    await render({})

    const groups = [...host.querySelectorAll("[data-entry]")].map(g => g.getAttribute("data-entry"))
    expect(groups).toEqual(["run:a1b2c3d4e5", "watcher", "run:cron1"])
    const run = host.querySelector('[data-entry="run:a1b2c3d4e5"]')!
    expect(run.textContent).toContain("PROJ-12")
    expect(run.textContent).toContain("$5.55")
    expect([...run.querySelectorAll("[data-node]")].map(n => n.getAttribute("data-node"))).toEqual(["triage", "code-review"])
    expect(run.querySelector('[data-node="code-review"]')!.textContent).toContain("out of tries: still asks for a test")
    expect(host.querySelector('[data-entry="watcher"]')!.textContent).toContain("queue skipped PROJ-44")
    expect(host.querySelector('[data-entry="run:cron1"] [data-node]')).toBeNull()
    expect(host.querySelector('[data-entry="run:cron1"]')!.textContent).toContain("nothing to do")
  })

  it("asks the API for the filters in the URL, and puts a changed filter back in it", async () => {
    await render({ flow: "ticket-to-pr", level: "fail", q: "PROJ" })

    expect(fetched.find(u => u.startsWith("/api/logs"))).toBe("/api/logs?flow=ticket-to-pr&level=fail&q=PROJ")
    const level = host.querySelector<HTMLSelectElement>('select[aria-label="Level"]')!
    await act(async () => {
      level.value = "warn"
      level.dispatchEvent(new Event("change", { bubbles: true }))
    })
    expect(onFilter).toHaveBeenLastCalledWith({ flow: "ticket-to-pr", level: "warn", q: "PROJ" })
  })

  it("opens a failed Node to its output, and shows it all on asking", async () => {
    await render({ run: "a1b2c3d4e5", node: "code-review" })

    const line = host.querySelector('[data-node="code-review"]')!
    expect(line.getAttribute("data-highlight")).toBe("true")
    expect(host.textContent).toContain("the last message")
    await click(host.querySelector('button[aria-label="Show all"]')!)
    expect(fetched).toContain("/api/runs/a1b2c3d4e5/nodes/code-review/output")
    expect(host.textContent).toContain("the whole output")
  })

  it("follows /ws/logs for the same filters, adding new lines in place, and stops while paused", async () => {
    await render({ flow: "ticket-to-pr", level: "warn" })
    const socket = FakeSocket.all.at(-1)!
    expect(socket.url).toMatch(/\/ws\/logs\?flow=ticket-to-pr&level=warn$/)

    await act(async () => socket.send([
      { kind: "watcher", at: 4, line: { at: 4, level: "error", kind: "start-failed", flowId: "ticket-to-pr", message: "ticket-to-pr: could not start a run: branch held by a kept worktree" } },
      { ...entries[0]!, run: { ...(entries[0] as Extract<LogEntry, { kind: "run" }>).run, status: "stopped" } } as LogEntry,
    ]))
    expect([...host.querySelectorAll("[data-entry]")].map(g => g.getAttribute("data-entry"))).toEqual(["watcher", "run:a1b2c3d4e5", "watcher", "run:cron1"])
    expect(host.textContent).toContain("could not start a run")
    expect(host.querySelector('[data-entry="run:a1b2c3d4e5"]')!.textContent).toContain("stopped")

    const live = host.querySelector('button[aria-label="Live"]')!
    expect(live.getAttribute("aria-pressed")).toBe("true")
    await click(live)
    expect(live.getAttribute("aria-pressed")).toBe("false")
    expect(socket.closed).toBe(true)
    const count = FakeSocket.all.length
    await click(live)
    expect(FakeSocket.all.length).toBe(count + 1)
  })

})
