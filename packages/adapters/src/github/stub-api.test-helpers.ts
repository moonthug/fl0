import { generateKeyPairSync, verify, type KeyObject } from "node:crypto"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect } from "vitest"

// Test helpers: an App key on disk and a stubbed GitHub API that checks its JWTs.
export const dir = mkdtempSync(join(tmpdir(), "fl0-app-"))

export const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
export const keyPath = join(dir, "app.pem")
writeFileSync(keyPath, privateKey.export({ type: "pkcs8", format: "pem" }))

const b64json = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"))

// Checks a Bearer JWT was signed with the App's key and carries the claims GitHub needs.
export function checkJwt(header: string | null, key: KeyObject = publicKey, appId = "42") {
  const jwt = /^Bearer (.+)$/.exec(header ?? "")?.[1]
  if (!jwt) throw new Error(`no bearer jwt: ${header}`)
  const [h, p, s] = jwt.split(".")
  if (!verify("sha256", Buffer.from(`${h}.${p}`), key, Buffer.from(s!, "base64url"))) throw new Error("bad jwt signature")
  expect(b64json(h!)).toEqual({ alg: "RS256", typ: "JWT" })
  const claims = b64json(p!)
  expect(claims.iss).toBe(appId)
  expect(claims.exp - claims.iat).toBeLessThanOrEqual(600)

  return claims
}

type Req = { method: string; path: string; headers: Headers; body?: any }
type Route = (req: Req) => { status: number; body: unknown }

// A stand-in for the GitHub API that records each request and answers by method and path.
export function stubApi(routes: Record<string, Route>) {
  const calls: Req[] = []
  const fetch = (async (url: string | URL, init: RequestInit = {}) => {
    const u = new URL(String(url))
    expect(u.origin).toBe("https://api.github.com")
    const req = { method: init.method ?? "GET", path: decodeURIComponent(u.pathname), headers: new Headers(init.headers), body: init.body ? JSON.parse(String(init.body)) : undefined }
    calls.push(req)
    const route = routes[`${req.method} ${req.path}`]
    const { status, body } = route ? route(req) : { status: 404, body: { message: "Not Found" } }

    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
  }) as typeof globalThis.fetch

  return { fetch, calls }
}

export const HOUR = 3600_000
// Far ahead, so a stub token never looks expired to an App on the real clock; a date near today expired the day it passed.
export const T0 = Date.parse("2999-01-01T12:00:00Z")

export function appRoutes(options: { tokens?: string[]; expiresIn?: number; now?: () => number; repo?: string; covers?: string[] } = {}): Record<string, Route> {
  const tokens = [...(options.tokens ?? ["ghs_one", "ghs_two", "ghs_three"])]
  // The App's own default clock: a fixed one made every token stale once the wall clock passed T0 + 55 minutes.
  const now = options.now ?? Date.now

  return {
    [`GET /repos/${options.repo ?? "o/r"}/installation`]: req => { checkJwt(req.headers.get("authorization")); return { status: 200, body: { id: 7 } } },
    "POST /app/installations/7/access_tokens": req => {
      checkJwt(req.headers.get("authorization"))
      // Like GitHub, refuses a token for a repo the installation doesn't cover.
      const outside = (req.body?.repositories ?? []).filter((r: string) => options.covers && !options.covers.includes(r))
      if (outside.length) return { status: 422, body: { message: "There is at least one repository that does not exist or is not accessible to the parent installation." } }
      return { status: 201, body: { token: tokens.shift(), expires_at: new Date(now() + (options.expiresIn ?? HOUR)).toISOString() } }
    },
    "GET /app": req => { checkJwt(req.headers.get("authorization")); return { status: 200, body: { slug: "fl0-bot", id: 42 } } },
    "GET /users/fl0-bot[bot]": () => ({ status: 200, body: { id: 9001, login: "fl0-bot[bot]" } }),
  }
}

