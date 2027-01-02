// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { ReviewerAgreement, ReviewerCounts } from "../lib/api.ts"
import { ReviewerBars } from "./ReviewerBars.tsx"

vi.mock("../lib/catalog.ts", () => ({ useCatalog: () => undefined }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let unmount = () => {}
afterEach(() => unmount())

function mount(reviewers: ReviewerAgreement[]) {
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(<ReviewerBars reviewers={reviewers} />))
  unmount = () => { act(() => root.unmount()); host.remove() }

  return host
}

const counts = (bothPass: number, falseApproves: string[], falseRejects: number, bothFail: number, costPerRunUsd = 0.25): ReviewerCounts => {
  const paired = bothPass + falseApproves.length + falseRejects + bothFail
  const passed = bothPass + falseRejects
  const failed = bothFail + falseApproves.length

  return {
    runs: paired, paired, agreed: bothPass + bothFail, bothPass, falseApproves, falseRejects, bothFail,
    truePassRate: passed ? bothPass / passed : null, trueFailRate: failed ? bothFail / failed : null, costPerRunUsd,
  }
}

const reviewer = (nodeId: string, versions: [number, ReviewerCounts][]): ReviewerAgreement => ({
  nodeId, ...versions[0]![1], byVersion: versions.map(([flowVersion, c]) => ({ flowVersion, ...c })),
})

const row = (host: HTMLElement, nodeId: string) => host.querySelector<HTMLElement>(`[data-reviewer="${nodeId}"]`)!

describe("ReviewerBars", () => {
  it("stacks a reviewer's paired Runs, false approves at the right end, with the version before beneath", () => {
    const host = mount([reviewer("code-review", [[2, counts(5, ["r1", "r2"], 1, 2, 0.5)], [1, counts(3, ["r0", "r00"], 1, 1)]])])
    const segments = [...row(host, "code-review").querySelectorAll<HTMLElement>("[data-bar='now'] [data-segment]")]

    expect(segments.map(s => [s.dataset.segment, s.style.width])).toEqual([["both-pass", "50%"], ["both-fail", "20%"], ["false-reject", "10%"], ["false-approve", "20%"]])
    expect(segments.at(-1)!.className).toContain("bg-error")
    expect(row(host, "code-review").querySelector("[data-bar='before']")).not.toBeNull()
    expect(row(host, "code-review").textContent).toContain("70% agreed")
    expect(row(host, "code-review").textContent).toContain("▲13%")
    expect(row(host, "code-review").textContent).toContain("✓ 83%")
    expect(row(host, "code-review").textContent).toContain("✗ 2 of 4")
    expect(row(host, "code-review").textContent).toContain("$0.50/Run")
  })

  it("links each false approve to its Run", () => {
    const host = mount([reviewer("review", [[1, counts(5, ["run-a", "run-b"], 0, 3)]])])
    const link = row(host, "review").querySelector<HTMLElement>("[data-false-approves]")!

    expect(link.textContent).toContain("2 false ✓")
    expect([...link.querySelectorAll("a")].map(a => a.getAttribute("href"))).toEqual(["#/runs/run-a", "#/runs/run-b"])
  })

  it("gives counts, not rates, below 5 paired Runs", () => {
    const host = mount([reviewer("gpt-review", [[1, counts(1, ["x"], 1, 0)]])])

    expect(row(host, "gpt-review").textContent).toContain("1 of 3 agreed")
    expect(row(host, "gpt-review").textContent).toContain("✓ 1 of 2")
  })

  it("says no person has reviewed a PR yet, and still gives the cost", () => {
    const host = mount([reviewer("browser-review", [[1, { ...counts(0, [], 0, 0, 1.2), runs: 3 }]])])

    expect(row(host, "browser-review").textContent).toContain("no PR reviewed by a person yet")
    expect(row(host, "browser-review").textContent).toContain("$1.20/Run")
    expect(row(host, "browser-review").querySelector("[data-bar]")).toBeNull()
  })
})
