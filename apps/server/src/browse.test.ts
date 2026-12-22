import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { browse, findChromium, freePort, newestCachedChromium } from "./browse.ts"

const scratch = () => mkdtempSync(join(tmpdir(), "fl0-browse-test-"))
const chromium = (() => {
  try {
    return findChromium()
  } catch {
    return undefined
  }
})()

describe("findChromium", () => {
  const saved = process.env.FL0_CHROMIUM
  afterEach(() => (saved === undefined ? delete process.env.FL0_CHROMIUM : (process.env.FL0_CHROMIUM = saved)))

  it("takes FL0_CHROMIUM over anything installed", () => {
    process.env.FL0_CHROMIUM = "/opt/chromium"

    expect(findChromium()).toBe("/opt/chromium")
  })
})

describe("newestCachedChromium", () => {
  it("picks the newest build that has a binary, by build number", () => {
    const cache = scratch()
    const add = (build: string, bin: string) => {
      mkdirSync(dirname(join(cache, build, bin)), { recursive: true })
      writeFileSync(join(cache, build, bin), "")
    }
    add("chromium-900", "chrome-linux/chrome")
    add("chromium-1100", "chrome-linux64/chrome")
    mkdirSync(join(cache, "chromium-1200"))
    mkdirSync(join(cache, "chromium_headless_shell-1300"))

    expect(newestCachedChromium(cache)).toBe(join(cache, "chromium-1100/chrome-linux64/chrome"))
  })

  it("finds nothing in an empty or missing cache", () => {
    expect(newestCachedChromium(scratch())).toBeUndefined()
    expect(newestCachedChromium(join(scratch(), "missing"))).toBeUndefined()
  })
})

describe("freePort", () => {
  it("hands out distinct ports", async () => {
    const ports = await Promise.all([freePort(), freePort(), freePort()])

    expect(new Set(ports).size).toBe(3)
  })
})

describe.skipIf(!chromium)("browse", () => {
  it("starts the app, runs the steps against the canvas and saves their screenshots", { timeout: 120_000 }, async () => {
    const out = scratch()
    let nodes = 0

    const { shots, errors } = await browse(async ({ page, url, shot }) => {
      await page.goto(`${url}#editor`)
      await page.waitForSelector(".react-flow__node")
      nodes = await page.locator(".react-flow__node").count()
      await shot("canvas")
    }, out)

    expect(nodes).toBeGreaterThan(0)
    expect(shots).toEqual([join(out, "canvas.png")])
    expect(existsSync(shots[0]!)).toBe(true)
    expect(errors).toEqual([])
  })

  it("draws numbered marks into the next screenshot only", { timeout: 120_000 }, async () => {
    const out = scratch()
    const seen: number[] = []
    const numbers: number[] = []
    const count = (page: import("playwright-core").Page) => page.locator("[data-fl0-mark]").count()

    const { shots } = await browse(async ({ page, url, shot, mark }) => {
      await page.goto(`${url}#editor`)
      await page.waitForSelector(".react-flow__node")
      numbers.push(await mark(".react-flow__node", "first node"))
      numbers.push(await mark({ x: 10, y: 10, width: 50, height: 20 }, "a corner"))
      seen.push(await count(page))
      await shot("marked")
      seen.push(await count(page))
      await expect(mark("#nothing-here", "missing")).rejects.toThrow(/isn't on screen/)
    }, out)

    expect(numbers).toEqual([1, 2])
    expect(seen).toEqual([4, 0])
    expect(shots).toEqual([join(out, "marked.png")])
  })
})
