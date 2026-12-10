import { type ChildProcess, spawn } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { createServer } from "node:net"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { type Page, chromium } from "playwright-core"
import { repoRoot } from "./paths.ts"

export type Steps = (tools: { page: Page; url: string; shot: (name: string) => Promise<string> }) => Promise<void>

// A port the OS has just handed out, so two previews (or a dev server) never collide.
export async function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer()
    probe.once("error", fail)
    probe.listen(0, () => {
      const { port } = probe.address() as { port: number }
      probe.close(() => done(port))
    })
  })
}

// The app as a user sees it, started from this checkout on free ports with a scratch copy of flows/ and a scratch database.
export class Preview {
  private constructor(
    readonly url: string,
    private readonly children: ChildProcess[],
    private readonly scratch: string,
    readonly output: () => string,
  ) {}

  static async start({ root = repoRoot, timeoutMs = 90_000 } = {}): Promise<Preview> {
    const [api, web] = [await freePort(), await freePort()]
    const scratch = mkdtempSync(join(tmpdir(), "fl0-preview-"))
    cpSync(resolve(root, "flows"), join(scratch, "flows"), { recursive: true })

    const env = { ...process.env, FL0_PORT: String(api), FL0_FLOWS: join(scratch, "flows"), FL0_DB: join(scratch, "fl0.db") }
    let log = ""
    const launch = (cwd: string, bin: string, args: string[]) => {
      const child = spawn(resolve(cwd, "node_modules/.bin", bin), args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] })
      child.stdout!.on("data", d => (log += d))
      child.stderr!.on("data", d => (log += d))

      return child
    }
    const children = [
      launch(resolve(root, "apps/server"), "tsx", ["src/server.ts"]),
      launch(resolve(root, "apps/web"), "vite", ["--port", String(web), "--strictPort", "--bypass-lock"]),
    ]
    const preview = new Preview(`http://localhost:${web}/`, children, scratch, () => log)

    // Ready once the web app answers and its proxy reaches the server.
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const ok = await fetch(`${preview.url}api/flows`).then(r => r.ok, () => false)
      if (ok) return preview
      await new Promise(r => setTimeout(r, 500))
    }
    await preview.stop()
    throw new Error(`the app did not start within ${timeoutMs / 1000}s:\n${log.slice(-2000)}`)
  }

  async stop(): Promise<void> {
    await Promise.all(this.children.map(child => new Promise<void>(done => {
      if (child.exitCode !== null) return done()
      child.once("exit", () => done())
      child.kill()
    })))
    rmSync(this.scratch, { recursive: true, force: true })
  }
}

const PLAYWRIGHT_CACHE = resolve(homedir(), "Library/Caches/ms-playwright")

// FL0_CHROMIUM if set, else Playwright's own Chromium if installed, else the newest one in its cache.
export function findChromium(cache = PLAYWRIGHT_CACHE): string {
  if (process.env.FL0_CHROMIUM) return process.env.FL0_CHROMIUM
  if (existsSync(chromium.executablePath())) return chromium.executablePath()

  const found = newestCachedChromium(cache)
  if (found) return found

  throw new Error("no Chromium found: run `npx playwright install chromium`, or set FL0_CHROMIUM to a Chromium binary")
}

// Playwright pins one Chromium build per release, but any build in its cache drives the app just as well.
export function newestCachedChromium(cache: string): string | undefined {
  const inside = [
    "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
    "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
    "chrome-linux64/chrome",
    "chrome-linux/chrome",
  ]
  const builds = existsSync(cache) ? readdirSync(cache).filter(d => /^chromium-\d+$/.test(d)) : []
  builds.sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]))

  for (const build of builds) {
    const found = inside.map(p => resolve(cache, build, p)).find(p => existsSync(p))
    if (found) return found
  }

  return undefined
}

// Starts the app, hands a page to the steps, and always cleans up; returns the screenshots taken and the page's errors.
export async function browse(steps: Steps, outDir: string): Promise<{ shots: string[]; errors: string[] }> {
  mkdirSync(outDir, { recursive: true })
  const preview = await Preview.start()
  const browser = await chromium.launch({ executablePath: findChromium() }).catch(async err => {
    await preview.stop()
    throw err
  })
  const shots: string[] = []
  const errors: string[] = []

  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 950 } })
    page.on("pageerror", err => errors.push(err.message))
    page.on("console", msg => msg.type() === "error" && errors.push(msg.text()))
    await page.goto(preview.url)

    const shot = async (name: string) => {
      const path = resolve(outDir, `${name.replace(/[^\w.-]+/g, "-")}.png`)
      await page.screenshot({ path })
      shots.push(path)

      return path
    }
    await steps({ page, url: preview.url, shot })
  } finally {
    await browser.close()
    await preview.stop()
  }

  return { shots, errors }
}

export async function loadSteps(file: string): Promise<Steps> {
  const mod = await import(pathToFileURL(resolve(file)).href)
  if (typeof mod.default !== "function") throw new Error(`${file} must export a default async function ({ page, url, shot })`)

  return mod.default
}
