import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fl0Pids } from "@fl0/engine"
import { describe, expect, it } from "vitest"
import { recordWatcher } from "./watch-pid.ts"

describe("recordWatcher", () => {
  it("records fl0 watch's pid where a Run's agent is refused to signal it, and takes it away when the watcher stops", () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-watch-pid-"))
    const forget = recordWatcher(dir)

    expect(readFileSync(join(dir, ".fl0/watch.pid"), "utf8").trim()).toBe(String(process.pid))
    expect(fl0Pids(join(dir, ".fl0/worktrees/run-1"))).toContain(process.pid)
    forget()
    expect(existsSync(join(dir, ".fl0/watch.pid"))).toBe(false)
    rmSync(dir, { recursive: true, force: true })
  })
})
