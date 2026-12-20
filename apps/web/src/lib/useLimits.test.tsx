// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { LimitsInForce } from "./api.ts"
import type { RunEventView } from "./runLog.ts"
import { clockOf, limitsVersion, usd, useLimits } from "./useLimits.ts"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const read = vi.fn<(id: string) => Promise<LimitsInForce>>()
vi.mock("./api.ts", () => ({ api: { limits: (id: string) => read(id) } }))

const ev = (e: Record<string, unknown>) => ({ runId: "r1", seq: 0, at: "2026-12-20T21:14:00.000Z", ...e }) as RunEventView
const inForce = (runId: string, usd: number): LimitsInForce => ({ runId, spentUsd: 1, budget: { usd, flowUsd: 13 }, nodes: {} })

describe("the limits helpers", () => {
  it("writes whole dollars without cents, and others with two places", () => {
    expect(usd(25)).toBe("$25")
    expect(usd(11.2)).toBe("$11.20")
  })

  it("gives the local time a limit was changed as HH:MM", () => {
    expect(clockOf(new Date(2026, 11, 20, 9, 5).toISOString())).toBe("09:05")
  })

  it("moves its version on events that change spend or limits, and not on logs", () => {
    const base = [ev({ kind: "run.started" }), ev({ kind: "node.started", nodeId: "a" })]
    expect(limitsVersion([...base, ev({ kind: "node.log", nodeId: "a" })])).toBe(limitsVersion(base))
    for (const kind of ["run.limits", "node.finished", "node.failed", "node.retrying", "run.finished"]) {
      expect(limitsVersion([...base, ev({ kind, nodeId: "a" })])).toBe(limitsVersion(base) + 1)
    }
  })
})

describe("useLimits", () => {
  let host: HTMLDivElement
  let unmount = () => {}
  afterEach(() => unmount())

  function mount() {
    const seen: (LimitsInForce | undefined)[] = []
    function Probe({ runId, version }: { runId: string; version: number }) {
      seen.push(useLimits(runId, version).limits)
      return null
    }
    host = document.createElement("div")
    const root = createRoot(host)
    unmount = () => act(() => root.unmount())
    const render = (runId: string, version: number) => act(async () => root.render(<Probe runId={runId} version={version} />))

    return { seen, render }
  }

  it("reads the limits again when a run.limits event moves the version", async () => {
    read.mockReset().mockResolvedValueOnce(inForce("r1", 13)).mockResolvedValueOnce(inForce("r1", 25))
    const { seen, render } = mount()
    const events = [ev({ kind: "run.started" })]
    await render("r1", limitsVersion(events))
    expect(seen.at(-1)?.budget.usd).toBe(13)

    await render("r1", limitsVersion([...events, ev({ kind: "run.limits", budgetUsd: 25 })]))
    expect(read).toHaveBeenCalledTimes(2)
    expect(seen.at(-1)?.budget.usd).toBe(25)
  })

  it("gives nothing for another Run until that Run's limits are read", async () => {
    let answer = (_: LimitsInForce) => {}
    read.mockReset().mockResolvedValueOnce(inForce("r1", 13)).mockReturnValueOnce(new Promise(r => { answer = r }))
    const { seen, render } = mount()
    await render("r1", 0)
    await render("r2", 0)
    expect(seen.at(-1)).toBeUndefined()

    await act(async () => answer(inForce("r2", 30)))
    expect(seen.at(-1)?.runId).toBe("r2")
  })
})
