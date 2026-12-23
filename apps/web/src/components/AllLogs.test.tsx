// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { LogEntry } from "../lib/logs.ts"
import type { LogsFilter } from "../lib/route.ts"
import { AllLogs } from "./AllLogs.tsx"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const entries: LogEntry[] = [
  { kind: "run", at: 3, run: { id: "a1b2c3d4e5", flowId: "ticket-to-pr", status: "failed", subject: "PROJ-12 Retry uploads", startedAt: "2026-12-19T08:12:42Z", durationMs: 711000, costUsd: 5.55, quiet: false }, nodes: [
    { nodeId: "triage", label: "Triage", type: "agent", state: "finished", startedAt: new Date(2026, 11, 19, 8, 13, 41).toISOString(), durationMs: 68000, costUsd: 0.68, attempts: 1, port: "out" },
    { nodeId: "code-review", label: "Code review", type: "agent", state: "failed", durationMs: 122000, costUsd: 0.77, attempts: 3, reason: "out of tries: still asks for a test", output: "the last message", truncated: true },
  ] },
  { kind: "watcher", at: 2, line: { at: 2, level: "warn", kind: "queue-skip", flowId: "ticket-to-pr", trigger: "tracker", ticket: "PROJ-44", message: "ticket-to-pr: queue skipped PROJ-44: blocked by an open ticket" } },
  { kind: "run", at: 1, run: { id: "cron1", flowId: "pick-next", status: "succeeded", subject: "cron */15 * * * *", startedAt: "2026-12-19T08:00:00Z", durationMs: 400, costUsd: 0, quiet: true }, nodes: [{ nodeId: "pick", label: "Pick", type: "script", state: "finished", costUsd: 0, attempts: 1, port: "out" }] },
]

// Stands in for /ws/logs: the test sends what the server would.
class FakeSocket {
  static all: FakeSocket[] = []
  onmessage?: (m: { data: string }) => void
  onclose?: () => void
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
let onPickRun: ReturnType<typeof vi.fn<(id: string) => void>>

beforeEach(() => {
  fetched = []
  onFilter = vi.fn()
  onPickRun = vi.fn()
  FakeSocket.all = []
  vi.stubGlobal("WebSocket", FakeSocket)
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    fetched.push(url)
    const body = url.includes("/output") ? { output: "the whole output" } : url.startsWith("/api/flows") ? [] : { items: entries }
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
  await act(async () => root.render(<AllLogs filter={filter} onFilter={onFilter} onPickRun={onPickRun} />))
  await act(async () => {})
}

const click = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })))

describe("AllLogs", () => {
  it("picks a Run from the Run picker, rather than filtering to it", async () => {
    await render({})
    const pick = host.querySelector<HTMLSelectElement>('select[aria-label="Run"]')!
    await act(async () => {
      pick.value = "cron1"
      pick.dispatchEvent(new Event("change", { bubbles: true }))
    })

    expect(onPickRun).toHaveBeenCalledWith("cron1")
    expect(onFilter).not.toHaveBeenCalled()
  })

  it("opens a Run from its entry by picking it", async () => {
    await render({})
    await click([...host.querySelectorAll('[data-entry="run:a1b2c3d4e5"] a')].find(a => a.textContent === "Open Run →")!)

    expect(onPickRun).toHaveBeenCalledWith("a1b2c3d4e5")
  })

  it("links to this view on the Runs page", async () => {
    await render({ level: "fail", q: "x" })
    const link = [...host.querySelectorAll("a")].find(a => a.textContent === "/runs")!

    expect(link.getAttribute("href")).toBe("#/runs?level=fail&q=x")
  })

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

  it("shows when each Node started, in its row's time column", async () => {
    await render({})

    expect(host.querySelector('[data-node="triage"] time')!.textContent).toBe("08:13:41")
    expect(host.querySelector('[data-node="code-review"] time')).toBeNull()
  })

  it("loads the older page on request, from the cursor the last page gave, until there is none", async () => {
    const line = (id: number): LogEntry => ({ kind: "watcher", at: 10 - id, line: { id, at: 10 - id, level: "info", kind: "watching", message: `line ${id}` } })
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      fetched.push(url)
      const body = url.startsWith("/api/flows") ? [] : url.includes("cursor=c1") ? { items: [line(2)] } : { items: [line(1)], next: "c1" }
      return new Response(JSON.stringify(body))
    }))
    await render({})
    const older = () => [...host.querySelectorAll("button")].find(b => b.textContent === "Load older")

    await click(older()!)

    expect(fetched).toContain("/api/logs?cursor=c1")
    expect([...host.querySelectorAll('[data-entry="watcher"]')].map(e => e.textContent)).toEqual([expect.stringContaining("line 1"), expect.stringContaining("line 2")])
    expect(older()).toBeUndefined()
  })

  it("shows why a Run failed when its Nodes don't say", async () => {
    const failed: LogEntry = { kind: "run", at: 5, run: { id: "r-end", flowId: "bug-fix", status: "failed", reason: "could not make a worktree: branch held", startedAt: "2026-12-19T08:20:00Z", costUsd: 0, quiet: false }, nodes: [] }
    vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify(url.startsWith("/api/flows") ? [] : { items: [failed] }))))
    await render({})

    expect(host.querySelector('[data-entry="run:r-end"]')!.textContent).toContain("could not make a worktree: branch held")
  })

  it("keeps two watcher lines with the same time and message, told apart by their ids", async () => {
    const line = (id: number): LogEntry => ({ kind: "watcher", at: 9, line: { id, at: 9, level: "info", kind: "watching", message: "watching ticket-to-pr" } })
    vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify(url.startsWith("/api/flows") ? [] : { items: [line(1), line(2)] }))))
    await render({})

    expect(host.querySelectorAll('[data-entry="watcher"]')).toHaveLength(2)
  })

  it("shows only the answer for the filters in the URL, however the requests finish", async () => {
    const answers: Record<string, (body: unknown) => void> = {}
    vi.stubGlobal("fetch", vi.fn((url: string) => url.startsWith("/api/flows")
      ? Promise.resolve(new Response("[]"))
      : new Promise<Response>(resolve => (answers[url] = body => resolve(new Response(JSON.stringify(body)))))))
    await render({ flow: "old" })
    await render({ flow: "new" })
    const run = (id: string): LogEntry => ({ kind: "run", at: 1, run: { id, flowId: id, status: "succeeded", startedAt: "2026-12-19T08:00:00Z", costUsd: 1, quiet: false }, nodes: [] })

    await act(async () => answers["/api/logs?flow=new"]!({ items: [run("new-run")] }))
    await act(async () => answers["/api/logs?flow=old"]!({ items: [run("old-run")] }))

    expect([...host.querySelectorAll("[data-entry]")].map(g => g.getAttribute("data-entry"))).toEqual(["run:new-run"])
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

  it("keeps the cut output and says so when the whole output can't be fetched", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => (url.includes("/output") ? new Response("{}", { status: 500 }) : new Response(JSON.stringify(url.startsWith("/api/flows") ? [] : { items: entries })))))
    const unhandled = vi.fn()
    process.on("unhandledRejection", unhandled)
    try {
      await render({ run: "a1b2c3d4e5", node: "code-review" })
      await click(host.querySelector('button[aria-label="Show all"]')!)
      await act(async () => {})

      expect(host.textContent).toContain("the last message")
      expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/couldn't load the whole output/)
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off("unhandledRejection", unhandled)
    }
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

  it("says when the live stream drops, then reconnects and fetches what it missed", async () => {
    vi.useFakeTimers()
    try {
      await render({})
      const live = host.querySelector('button[aria-label="Live"]')!
      const count = FakeSocket.all.length
      const asked = fetched.filter(u => u.startsWith("/api/logs")).length

      await act(async () => FakeSocket.all.at(-1)!.onclose?.())
      expect(live.textContent).toContain("reconnecting")
      await act(async () => void vi.advanceTimersByTime(3000))

      expect(FakeSocket.all.length).toBe(count + 1)
      expect(fetched.filter(u => u.startsWith("/api/logs")).length).toBe(asked + 1)
    } finally {
      vi.useRealTimers()
    }
  })
})
