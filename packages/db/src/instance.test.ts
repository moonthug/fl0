import { mkdtempSync, realpathSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { DbOwnedElsewhere, dbOwner, openDb } from "./client.ts"

const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "fl0-owner-")))

describe("a database's owner", () => {
  it("is the first folder to open it, which can open it again; another folder is refused, told whose it is", () => {
    const [a, b, dir] = [temp(), temp(), temp()]
    const path = join(dir, "fl0.sqlite")

    openDb(path, { folder: a }).$client.close()
    expect(dbOwner(path)).toBe(a)
    openDb(path, { folder: a }).$client.close()

    expect(() => openDb(path, { folder: b })).toThrow(DbOwnedElsewhere)
    expect(() => openDb(path, { folder: b })).toThrow(`${path} belongs to the fl0 in ${a}; this one is ${b}`)
  })

  it("isn't recorded by an opener that names no folder", () => {
    const path = join(temp(), "fl0.sqlite")
    openDb(path).$client.close()

    expect(dbOwner(path)).toBeUndefined()
  })
})
