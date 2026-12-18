// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Health } from "./api.ts"
import { useFolder } from "./useFolder.ts"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const health = vi.fn<() => Promise<Health>>()
vi.mock("./api.ts", () => ({ api: { health: () => health() } }))

let seen: ReturnType<typeof useFolder>

function Probe() {
  seen = useFolder()
  return null
}

describe("useFolder", () => {
  let unmount = () => {}

  async function mount() {
    const root = createRoot(document.createElement("div"))
    await act(async () => root.render(<Probe />))
    unmount = () => act(() => root.unmount())
  }

  beforeEach(() => {
    health.mockReset()
    document.title = "before"
  })
  afterEach(() => unmount())

  it("reads the server's folder, shortened against its home, and titles the tab with it", async () => {
    health.mockResolvedValue({ ok: true, dir: "/home/sam/widgets", home: "/home/sam" })
    await mount()

    expect(seen).toEqual({ name: "widgets", path: "~/widgets" })
    expect(document.title).toBe("widgets · fl0")
    expect(health).toHaveBeenCalledTimes(1)
  })

  it("shows no folder from a server that doesn't name one, or can't be reached", async () => {
    health.mockResolvedValue({ ok: true })
    await mount()
    expect(seen).toBeUndefined()
    expect(document.title).toBe("fl0")
    unmount()

    health.mockRejectedValue(new Error("/api/health: 502"))
    await mount()
    expect(seen).toBeUndefined()
    expect(document.title).toBe("fl0")
  })
})
