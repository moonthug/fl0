import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { createItsaplan, type Adapter } from "@fl0/adapters"
import { fakePlan } from "@fl0/adapters/testing"
import { FlowVersions, openDb } from "@fl0/db"
import { createApp } from "./app.ts"
import { FlowFolder } from "./flows.ts"

// A Flow started by one trigger, then done.
const flowWith = (id: string, trigger: Record<string, unknown>) => ({
  id,
  name: id,
  version: 1,
  policy: { budgetUsd: 1 },
  nodes: [
    { id: "start", type: "trigger", label: "Start", x: 0, y: 0, ...trigger },
    { id: "done", type: "end", label: "Done", x: 200, y: 0 },
  ],
  edges: [{ id: "s-d", from: { node: "start", port: "out" }, to: { node: "done", port: "in" } }],
})

function setup(adapters: Record<string, Adapter>, secrets: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "fl0-queue-"))
  writeFileSync(join(dir, "ticket-to-pr.json"), JSON.stringify(flowWith("ticket-to-pr", { source: "adapter", adapter: "itsaplan", event: "issue.queue", config: { project: "TST" }, overlap: "skip" })))
  writeFileSync(join(dir, "nightly.json"), JSON.stringify(flowWith("nightly", { source: "cron", cron: "0 2 * * *" })))
  const app = createApp({ flows: new FlowFolder(dir, () => []), versions: new FlowVersions(openDb(":memory:")), skills: () => [], adapters, secrets: () => secrets })

  return async (id: string, node?: string) => {
    const res = await app.request(`/api/flows/${id}/queue${node ? `?node=${node}` : ""}`)
    return { status: res.status, body: (await res.json()) as any }
  }
}

describe("GET /api/flows/:id/queue", () => {
  it("lists a queue-triggered Flow's ready tickets in order, then the held ones with what holds them", async () => {
    const plan = fakePlan()
    const first = plan.add({ title: "Add retry" })
    plan.add({ title: "Show progress" })
    plan.block(first, plan.add({ title: "Cancel an import" }))
    plan.add({ title: "Old idea", labelIds: [201] })
    const queue = setup({ itsaplan: createItsaplan({ client: async () => plan.client, env: {} }) })

    expect(await queue("ticket-to-pr")).toEqual({
      status: 200,
      body: {
        queue: {
          ready: [{ key: "TST-1", title: "Add retry" }, { key: "TST-2", title: "Show progress" }],
          skipped: [
            { key: "TST-3", title: "Cancel an import", hold: { kind: "blocked", by: [{ key: "TST-1" }] } },
            { key: "TST-4", title: "Old idea", hold: { kind: "label", label: "parked" } },
          ],
        },
      },
    })
  })

  it("passes on a ready ticket's stack as the adapter gives it", async () => {
    const plan = fakePlan()
    plan.block(plan.add({ title: "Show progress", columnId: 105 }), plan.add({ title: "Cancel an import" }))
    const openPullRequests = async () => [{ number: 15, url: "https://github.com/acme/widgets/pull/15", draft: false, base: "main" }]
    const queue = setup({ itsaplan: createItsaplan({ client: async () => plan.client, env: { FL0_ITSAPLAN_TICKET_URL: "https://plan.example.com/browse/{key}" }, openPullRequests }) })

    expect((await queue("ticket-to-pr")).body.queue.ready).toEqual([
      { key: "TST-2", title: "Cancel an import", url: "https://plan.example.com/browse/TST-2", stacksOn: { key: "TST-1", url: "https://plan.example.com/browse/TST-1", pr: 15, prUrl: "https://github.com/acme/widgets/pull/15" } },
    ])
  })

  it("answers null for a Flow no queue starts, and 404 for no Flow", async () => {
    const queue = setup({ itsaplan: createItsaplan({ client: async () => fakePlan().client, env: {} }) })

    expect(await queue("nightly")).toEqual({ status: 200, body: { queue: null } })
    expect((await queue("nope")).status).toBe(404)
  })

  it("reads the queue of the trigger asked for, and answers null for a Node that isn't a queue trigger", async () => {
    const plan = fakePlan()
    plan.add({ title: "Add retry" })
    const queue = setup({ itsaplan: createItsaplan({ client: async () => plan.client, env: {} }) })

    expect((await queue("ticket-to-pr", "start")).body.queue.ready).toEqual([{ key: "TST-1", title: "Add retry" }])
    expect(await queue("ticket-to-pr", "done")).toEqual({ status: 200, body: { queue: null } })
  })

  it("gives a board it can't read as an error, with no secret in it", async () => {
    const queue = setup({ itsaplan: createItsaplan({ client: async () => ({ call: async () => { throw new Error("itsaplan get_project failed (401): bad token s3cret-token") } }), env: {} }) }, ["s3cret-token"])

    const { status, body } = await queue("ticket-to-pr")
    expect(status).toBe(200)
    expect(body.error).toMatch(/401/)
    expect(JSON.stringify(body)).not.toContain("s3cret-token")
  })
})
