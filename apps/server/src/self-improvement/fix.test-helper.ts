import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { createGithub, type GithubOptions } from "@fl0/adapters"
import type { Workspaces } from "@fl0/engine"
import { Flow, renderTemplate } from "@fl0/graph"
import { flowEntries } from "../cli/context.ts"
import { formatFlow } from "../flows.ts"

export const APP = { name: "fl0-app[bot]", email: "1+fl0-app[bot]@users.noreply.github.com" }
const REPO = "acme/widgets"

const ok = (value: unknown) => ({ exitCode: 0, stdout: typeof value === "string" ? value : JSON.stringify(value), stderr: "" })

export const widgets = (version: number, id = "widgets") => Flow.parse({
  id, name: id, version, policy: { budgetUsd: 5 },
  nodes: [
    { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
    { id: "build", type: "script", label: "Build", cmd: ["true"], x: 0, y: 0 },
    { id: "done", type: "end", label: "Done", x: 0, y: 0 },
  ],
  edges: [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }, { id: "b-d", from: { node: "build", port: "out" }, to: { node: "done", port: "in" } }],
})

// The fix Flow as fl0 validate loads it.
export async function fixFlow() {
  const [entry] = await flowEntries([fileURLToPath(new URL("../../../../flows/self-improvement-fix.json", import.meta.url))])
  if (!entry?.ok) throw new Error(`fix.json isn't valid: ${JSON.stringify(entry)}`)

  return entry.flow
}

type PullRequest = { number: number; head: string; title: string; body: string; labels: string[] }

// A repo whose flows/ holds widgets and Self Improvement's own file, with a test that names widgets; a stand-in pnpm and gh.
export function fixWorld(o: { open?: string[] } = {}) {
  const root = mkdtempSync(join(tmpdir(), "fl0-fix-"))
  const repo = join(root, "repo")
  const bin = join(root, "bin")
  const failing = join(root, "pnpm-fails")
  const ran = join(root, "pnpm-ran")

  mkdirSync(join(repo, "flows"), { recursive: true })
  mkdirSync(join(repo, "apps/server/src"), { recursive: true })
  writeFileSync(join(repo, "flows/widgets.json"), formatFlow(widgets(1)))
  writeFileSync(join(repo, "flows/self-improvement.json"), formatFlow(widgets(1, "self-improvement")))
  writeFileSync(join(repo, "apps/server/src/widgets.test.ts"), `// reads ../../../flows/widgets.json\n`)
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=sam", "-c", "user.email=sam@example.com", ...args], { cwd: repo, encoding: "utf8" })
  git("init", "-q", "-b", "main")
  git("add", "-A")
  git("commit", "-qm", "Start")
  git("update-ref", "refs/remotes/origin/main", "HEAD")

  // pnpm fl0 validate fails while the failing file is there; every call is written down.
  mkdirSync(bin)
  writeFileSync(join(bin, "pnpm"), `#!/bin/sh\necho "$*" >> '${ran}'\nif [ "$1" = fl0 ] && [ -f '${failing}' ]; then echo "widgets: node build has no edge out"; exit 1; fi\nexit 0\n`)
  chmodSync(join(bin, "pnpm"), 0o755)
  const path = process.env.PATH
  process.env.PATH = `${bin}:${path}`

  const opened: PullRequest[] = []
  const github = createGithub({
    repo: REPO,
    env: {},
    app: { token: async () => "ghs_test", identity: async () => APP } as unknown as NonNullable<GithubOptions["app"]>,
    git: async () => ok(""),
    gh: async args => {
      const line = args.join(" ")
      const flag = (name: string) => args[args.indexOf(name) + 1]!
      if (line.startsWith("repo view")) return ok({ nameWithOwner: REPO, defaultBranchRef: { name: "main" } })
      if (line.startsWith("pr list") && args.includes("--label")) {
        return ok((o.open ?? []).map((head, i) => ({ number: 90 + i, title: "A fix", url: `https://github.com/${REPO}/pull/${90 + i}`, headRefName: head, baseRefName: "main", state: "OPEN", isDraft: false, author: APP })))
      }
      if (line.startsWith("pr list")) return ok(opened.filter(pr => pr.head === flag("--head")).map(pr => ({ number: pr.number, url: `https://github.com/${REPO}/pull/${pr.number}`, headRefName: pr.head, baseRefName: "main", isDraft: false })))
      if (line.startsWith(`api repos/${REPO}/compare/`)) return ok({ ahead_by: 1 })
      if (line.startsWith("pr create")) {
        const number = 42 + opened.length
        opened.push({ number, head: flag("--head"), title: flag("--title"), body: flag("--body"), labels: args.flatMap((a, i) => (args[i - 1] === "--label" ? [a] : [])) })

        return ok(`https://github.com/${REPO}/pull/${number}\n`)
      }

      return { exitCode: 1, stdout: "", stderr: `unstubbed gh ${line}` }
    },
  })

  // A Run of a Flow with a worktree works in the repo, on the branch it names; any other in the folder fl0 runs in.
  const workspaces: Workspaces = {
    open: async ({ flow, trigger }) => {
      if (flow.workspace.type !== "worktree") return { type: "shared", path: process.cwd() }
      const branch = renderTemplate(flow.workspace.branch, { trigger })
      git("checkout", "-q", "-B", branch)

      return { type: "worktree", path: repo, branch, base: "origin/main" }
    },
    close: async () => ({ removed: false }),
  }

  return {
    repo,
    github,
    opened,
    workspaces,
    failValidate: (fails: boolean) => (fails ? writeFileSync(failing, "") : rmSync(failing, { force: true })),
    pnpm: () => (existsSync(ran) ? readFileSync(ran, "utf8").trim().split("\n") : []),
    read: (file: string) => readFileSync(join(repo, file), "utf8"),
    write: (file: string, text: string) => writeFileSync(join(repo, file), text),
    log: () => git("log", "--format=%an <%ae>|%s", "main..HEAD", "--"),
    head: () => git("rev-parse", "--abbrev-ref", "HEAD").trim(),
    close: () => {
      process.env.PATH = path
      rmSync(root, { recursive: true, force: true })
    },
  }
}

// What the editing agent does: sets the Flow's version, and gives its build Node a longer timeout.
export function bump(world: ReturnType<typeof fixWorld>, file: string, version: number) {
  const flow = JSON.parse(world.read(file)) as { version: number; nodes: { id: string; timeoutSec?: number }[] }
  flow.version = version
  flow.nodes.find(n => n.id === "build")!.timeoutSec = 900
  world.write(file, `${JSON.stringify(flow, null, 2)}\n`)
}
