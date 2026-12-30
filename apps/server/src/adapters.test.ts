import { describe, expect, it } from "vitest"
import { github, openPullRequestsFrom } from "./adapters.ts"

describe("openPullRequestsFrom", () => {
  it("lists a branch's open PRs through the github adapter's op, in the repo it is set up for", async () => {
    const asked: unknown[] = []
    const op = {
      ...github.ops.listPullRequests!,
      run: async (input: unknown) => {
        asked.push(input)
        return { pullRequests: [{ number: 15, title: "t", body: "", url: "https://github.com/acme/widgets/pull/15", head: "fl0/proj-15", base: "main", state: "OPEN", draft: false, author: "fl0-app" }] }
      },
    }

    expect(await openPullRequestsFrom(op)!("fl0/proj-15")).toEqual([{ number: 15, url: "https://github.com/acme/widgets/pull/15", draft: false, base: "main" }])
    expect(asked).toEqual([{ state: "open", head: "fl0/proj-15", limit: 30 }])
  })

  it("leaves out a PR from a fork, whose branch only shares the name", async () => {
    const pull = (number: number, fork?: boolean) => ({ number, title: "t", body: "", url: `https://github.com/acme/widgets/pull/${number}`, head: "fl0/proj-15", base: "main", state: "OPEN", draft: false, author: "a", ...(fork ? { fork } : {}) })
    const op = { ...github.ops.listPullRequests!, run: async () => ({ pullRequests: [pull(15), pull(16, true)] }) }

    expect((await openPullRequestsFrom(op)!("fl0/proj-15")).map(p => p.number)).toEqual([15])
  })

  it("gives nothing to read with when there is no github op", () => {
    expect(openPullRequestsFrom(undefined)).toBeUndefined()
  })
})
