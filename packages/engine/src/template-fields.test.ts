import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const src = import.meta.dirname
const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter(f => f.endsWith(".ts") && !f.endsWith(".test.ts"))

// templateOf takes only fields on @fl0/graph's list, so reading them through it keeps the canvas and validation in step with the engine.
describe("the engine's template fields", () => {
  it("are read through templateOf wherever they are filled in", () => {
    const direct = files.flatMap(file =>
      readFileSync(join(src, file), "utf8").split("\n").flatMap((line, i) => (/render(Template|Options|Value)\(\s*node\./.test(line) ? [`${file}:${i + 1}: ${line.trim()}`] : [])),
    )

    expect(files.length).toBeGreaterThan(10)
    expect(direct).toEqual([])
  })
})
