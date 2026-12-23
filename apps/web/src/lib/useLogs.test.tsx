// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { LogEntry } from "./logs.ts"
import { useLogs } from "./useLogs.ts"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

class FakeSocket {
  static all: FakeSocket[] = []
  onmessage?: (m: { data: string }) => void
  onopen?: () => void
  onclose?: () => void
  constructor(readonly url: string) { FakeSocket.all.push(this) }
  close() {}
  send(entries: LogEntry[]) { this.onmessage?.({ data: JSON.stringify({ entries }) }) }
}

const run = (status: string, seq: number): LogEntry => ({ kind: "run", at: 1, seq, run: { id: "r1", flowId: "f", status, startedAt: "2026-12-19T08:00:00Z", costUsd: 0, quiet: false }, nodes: [] })

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
let answer: (entries: LogEntry[]) => void
beforeEach(() => {
  FakeSocket.all = []
  vi.stubGlobal("WebSocket", FakeSocket)
  // The snapshot is held until the test answers it, so the socket can speak first.
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { answer = items => resolve(new Response(JSON.stringify({ items }))) })))
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

function Shown() {
  const { entries } = useLogs({ run: "r1" }, true)

  return <p>{entries.map(e => (e.kind === "run" ? e.run.status : "")).join(",")}</p>
}

describe("useLogs", () => {
  it("keeps what the socket sent when an older snapshot arrives after it", async () => {
    await act(async () => root.render(<Shown />))
    act(() => FakeSocket.all[0]!.send([run("failed", 9)]))
    expect(host.textContent).toBe("failed")

    await act(async () => answer([run("running", 4)]))
    expect(host.textContent).toBe("failed")
  })

  it("takes the snapshot when it is newer than what the socket sent", async () => {
    await act(async () => root.render(<Shown />))
    act(() => FakeSocket.all[0]!.send([run("running", 4)]))

    await act(async () => answer([run("failed", 9)]))
    expect(host.textContent).toBe("failed")
  })
})
