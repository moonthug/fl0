import { describe, expect, it } from "vitest"
import { openDb, type Db } from "./client.ts"
import { recentEnds } from "./run-ends.ts"
import { runs } from "./schema.ts"

const add = (db: Db, id: string, startedAt: string, finishedAt: string | null, status = "failed", flowId = "f") =>
  db.insert(runs).values({ id, startedSeq: 0, flowId, flowVersion: 1, status, startedAt, finishedAt }).run()

describe("recentEnds", () => {
  it("lists a Flow's ended Runs newest end first, not newest start", () => {
    const db = openDb(":memory:")
    add(db, "late-start", "2026-01-01T00:02:00Z", "2026-01-01T00:03:00Z")
    add(db, "early-start", "2026-01-01T00:01:00Z", "2026-01-01T00:05:00Z", "succeeded")
    add(db, "going", "2026-01-01T00:04:00Z", null, "running")
    add(db, "other", "2026-01-01T00:04:00Z", "2026-01-01T00:09:00Z", "failed", "g")

    expect(recentEnds(db, "f", { limit: 5 })).toEqual([
      { id: "early-start", status: "succeeded", finishedAt: "2026-01-01T00:05:00Z" },
      { id: "late-start", status: "failed", finishedAt: "2026-01-01T00:03:00Z" },
    ])
    expect(recentEnds(db, "f", { limit: 1 }).map(r => r.id)).toEqual(["early-start"])
  })

  it("leaves out Runs that ended before since", () => {
    const db = openDb(":memory:")
    add(db, "a", "2026-01-01T00:00:00Z", "2026-01-01T00:01:00Z")
    add(db, "b", "2026-01-01T00:00:00Z", "2026-01-01T00:03:00Z")

    expect(recentEnds(db, "f", { since: "2026-01-01T00:02:00Z", limit: 5 }).map(r => r.id)).toEqual(["b"])
  })
})
