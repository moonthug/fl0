import { spawn } from "node:child_process"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { RunLeases, SqliteEventLog, openDb } from "@fl0/db"
import { describe, expect, it, vi } from "vitest"

// A cron trigger every second that starts a run lasting far longer than the test.
const flow = {
  id: "long",
  name: "Long",
  version: 1,
  policy: { budgetUsd: 1 },
  nodes: [
    { type: "trigger", id: "tick", label: "Tick", source: "cron", cron: "* * * * * *", x: 0, y: 0 },
    { type: "script", id: "work", label: "Work", cmd: ["node", "-e", "setTimeout(() => {}, 60000)"], x: 200, y: 0 },
    { type: "end", id: "done", label: "Done", x: 400, y: 0 },
  ],
  edges: [{ id: "tick-work", from: { node: "tick", port: "out" }, to: { node: "work", port: "in" } }, { id: "work-done", from: { node: "work", port: "out" }, to: { node: "done", port: "in" } }],
}

describe("fl0 watch on SIGHUP", () => {
  it("stops its run, records it stopped in fl0.db and gives its lease back", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-sighup-"))
    writeFileSync(join(dir, "long.json"), JSON.stringify(flow))
    const dbPath = join(dir, "fl0.db")
    const env = { ...process.env, FL0_DB: dbPath, FL0_FLOWS: dir, FL0_REPO: dir, FL0_HOME: dir, FL0_UNPINNED: "1", OTEL_EXPORTER_OTLP_ENDPOINT: "" }
    const cli = resolve(import.meta.dirname, "cli.ts")
    const child = spawn(process.execPath, ["--import", "tsx", cli, "watch", join(dir, "long.json")], { env, stdio: "pipe" })
    let out = ""
    child.stdout.on("data", d => (out += d))
    child.stderr.on("data", d => (out += d))
    const exited = new Promise<number | null>(res => child.on("exit", code => res(code)))

    const log = new SqliteEventLog(openDb(dbPath))
    await vi.waitFor(() => expect(log.runs().some(r => r.status === "running")).toBe(true), { timeout: 20_000, interval: 100 })
    const runId = log.runs().find(r => r.status === "running")!.id
    child.kill("SIGHUP")

    expect(await exited, out).toBe(0)
    expect(log.runs().find(r => r.id === runId)?.status).toBe("stopped")
    expect(new RunLeases(openDb(dbPath), "x").holder(runId)).toBeUndefined()
  }, 30_000)
})
