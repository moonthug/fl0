import { readFileSync } from "node:fs"
import { Engine, type Executor, type Executors, MemoryEventLog, type NodeResult, type RunEvent, type Stamped, type Workspaces, basicExecutors } from "@fl0/engine"
import { Flow } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import { describeReplay, replayRun } from "./replay.ts"

const flowJson = JSON.parse(readFileSync(new URL("../../../flows/fl0-ticket-to-pr.json", import.meta.url), "utf8"))
const at = { x: 0, y: 0 }
const workspaces: Workspaces = { open: async () => ({ type: "shared", path: "" }), close: async () => ({ removed: false }) }

// What each node returns, by node id, on each of its runs; the last one repeats, and a node not named finishes with {}.
type Script = Record<string, NodeResult[]>

// A Run recorded by a real engine whose executors answer from the script; triggers, decisions and Ends run as they do in fl0.
// limits, when given, is logged as a run.limits event straight after the Run starts, as fl0 run does.
async function record(flow: Flow, script: Script = {}, trigger: unknown = {}, limits?: Omit<Extract<RunEvent, { kind: "run.limits" }>, "kind" | "runId" | "by">) {
  const calls = new Map<string, number>()
  const scripted: Executor = {
    run: async node => {
      const n = calls.get(node.id) ?? 0
      calls.set(node.id, n + 1)
      const results = script[node.id] ?? []

      return results[n] ?? results.at(-1) ?? { kind: "finished", output: {} }
    },
  }
  const log = new MemoryEventLog()
  const executors = { agent: scripted, script: scripted, gate: scripted, store: scripted, human: scripted, subflow: scripted, trigger: basicExecutors.trigger, decision: basicExecutors.decision } as Executors
  const engine = new Engine({ log, workspaces, executors, sleep: async () => {} })
  const runId = engine.start(flow, trigger)
  if (limits) log.append({ kind: "run.limits", runId, ...limits, by: "alex" })
  let outcome = await engine.run(runId)
  // Nobody answers a waiting node here, so each times out.
  while (outcome.status === "waiting") outcome = (await engine.timeout(runId, engine.waiting(runId)[0]!.nodeId))!

  return { events: log.read(runId), outcome }
}

const out = (output: unknown, costUsd = 0): NodeResult => ({ kind: "finished", output, costUsd })
const edges = (events: Stamped[]) => events.flatMap(e => (e.kind === "edge.taken" ? [`${e.edgeId} #${e.traversal}`] : []))

describe("replaying a fl0-ticket-to-pr Run", () => {
  const flow = Flow.parse(flowJson)
  // The first review asks for changes and the second approves, so the review loop goes round once.
  // publish and review are subflow Nodes: each records the outputs its Subflow declares.
  const script: Script = {
    triage: [out({ clear: true })],
    changed: [out({ exitCode: 0 })],
    publish: [out({ number: 7, sha: "abc" })],
    review: [out({ approved: false, asks: "ticket" }), out({ approved: true, asks: "none" })],
  }

  it("takes the path the Run took, through the Flow as it stands", async () => {
    const { events, outcome } = await record(flow, script)
    expect(outcome.status).toBe("succeeded")
    expect(edges(events)).toContain("review-fail #1")

    const report = await replayRun(flow, events)

    expect(report.divergence).toBeUndefined()
    expect(report.replayed).toEqual(report.recorded)
    expect(report.recorded).toContain("edge review-fail #1")
    expect(report.recorded.at(-1)).toBe("finished succeeded")
    expect(describeReplay(report).at(-1)).toBe("same path")
  })

  it("names the first Edge that differs once the review switch sends the recorded outputs another way", async () => {
    const { events } = await record(flow, script)
    const changed = { ...flow, nodes: flow.nodes.map(n => (n.type === "decision" && n.id === "verdict" ? { ...n, cases: n.cases?.map(c => (c.id === "ticket-changes" ? { ...c, when: "false" } : c)) } : n)) }

    const report = await replayRun(changed, events)

    expect(report.divergence).toBe("edge taken differs after verdict (run 1): recorded review-fail #1, replayed review-out #1")
    expect(describeReplay(report).at(-1)).toBe(`diverged: ${report.divergence}`)
  })
})

describe("replaying a boolean decision", () => {
  const boolean = (expr: string) => Flow.parse({
    id: "test", name: "Test", version: 1, policy: { budgetUsd: 5 },
    nodes: [
      { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
      { id: "ok", type: "decision", label: "OK?", mode: "expr", expr, ...at },
      { id: "good", type: "end", label: "Good", ...at },
      { id: "bad", type: "end", label: "Bad", ...at },
    ],
    edges: [{ id: "s-ok", from: { node: "start", port: "out" }, to: { node: "ok", port: "in" } }, { id: "ok-yes", from: { node: "ok", port: "yes" }, to: { node: "good", port: "in" } }, { id: "ok-no", from: { node: "ok", port: "no" }, to: { node: "bad", port: "in" } }],
  })

  it("makes it again, so a changed condition shows", async () => {
    const { events } = await record(boolean("trigger.n > 1"), {}, { n: 2 })

    expect((await replayRun(boolean("trigger.n > 1"), events)).divergence).toBeUndefined()
    expect((await replayRun(boolean("trigger.n > 2"), events)).divergence).toBe("edge taken differs after ok (run 1): recorded ok-yes #1, replayed ok-no #1")
  })
})

describe("replaying a Run", () => {
  const start = { id: "start", type: "trigger", label: "Start", source: "manual", ...at }
  const script = (id: string) => ({ id, type: "script", label: id, cmd: ["true"], ...at })
  const end = (id: string) => ({ id, type: "end", label: id, ...at })
  const flow = (nodes: unknown[], edges: unknown[], budgetUsd = 5) => Flow.parse({ id: "test", name: "Test", version: 1, policy: { budgetUsd }, nodes, edges })
  // start → a → b → done
  const line = (edges: unknown[] = []) =>
    flow([start, script("a"), script("b"), end("done")], [{ id: "s-a", from: { node: "start", port: "out" }, to: { node: "a", port: "in" } }, { id: "a-b", from: { node: "a", port: "out" }, to: { node: "b", port: "in" } }, { id: "b-done", from: { node: "b", port: "out" }, to: { node: "done", port: "in" } }, ...edges])

  it("prints the recorded path next to the replayed one, then how often each Edge was taken", async () => {
    const { events } = await record(line())

    const lines = describeReplay(await replayRun(line(), events))

    expect(lines[0]).toMatch(/^ {2}recorded +replayed$/)
    expect(lines).toContainEqual(expect.stringMatching(/^ {2}edge a-b #1 +edge a-b #1$/))
    expect(lines).toContainEqual(expect.stringMatching(/^ {2}a-b +recorded 1 +replayed 1$/))
  })

  it("diverges at the Edge that sends a node round again, and stops once that node has no recorded output left", async () => {
    const { events } = await record(line())

    const report = await replayRun(line([{ id: "b-a", from: { node: "b", port: "out" }, to: { node: "a", port: "in" }, maxTraversals: 1 }]), events)

    expect(report.divergence).toBe("edge taken differs after b (run 1): recorded b-done #1, replayed b-a #1, b-done #1")
    expect(report.replayed.at(-1)).toBe("finished stopped")
  })

  it("diverges at a node that runs with nothing recorded for it, when no Edge before it differs", async () => {
    const { events } = await record(flow([start, script("a"), end("done")], [{ id: "s-a", from: { node: "start", port: "out" }, to: { node: "a", port: "in" } }, { id: "a-done", from: { node: "a", port: "out" }, to: { node: "done", port: "in" } }]))

    const report = await replayRun(flow([start, script("a"), script("b"), end("done")], [{ id: "s-a", from: { node: "start", port: "out" }, to: { node: "a", port: "in" } }, { id: "a-done", from: { node: "a", port: "out" }, to: { node: "b", port: "in" } }]), events)

    expect(report.divergence).toBe("node b has no recorded output left (run 1)")
  })

  it("diverges where a recorded Edge is no longer taken", async () => {
    const { events } = await record(line())
    const cut = flow([start, script("a"), script("b"), end("done")], [{ id: "s-a", from: { node: "start", port: "out" }, to: { node: "a", port: "in" } }, { id: "a-b", from: { node: "a", port: "out" }, to: { node: "b", port: "in" }, when: "false" }, { id: "b-done", from: { node: "b", port: "out" }, to: { node: "done", port: "in" } }])

    const report = await replayRun(cut, events)

    expect(report.divergence).toBe("edge taken differs after a (run 1): recorded a-b #1, replayed none")
  })

  it("diverges at a recorded node that never runs, when the Edges agree", async () => {
    // Two triggers both start; the Flow as it stands has lost one, with its branch.
    const other = { ...start, id: "other" }
    const { events } = await record(flow([start, other, end("done"), end("done2")], [{ id: "s-done", from: { node: "start", port: "out" }, to: { node: "done", port: "in" } }, { id: "o-done", from: { node: "other", port: "out" }, to: { node: "done2", port: "in" } }]))

    const report = await replayRun(flow([start, end("done")], [{ id: "s-done", from: { node: "start", port: "out" }, to: { node: "done", port: "in" } }]), events)

    expect(report.divergence).toBe("recorded node other never runs (run 1)")
  })

  it("diverges at a different final status", async () => {
    const { events } = await record(line())
    const failing = flow([start, script("a"), script("b"), { ...end("done"), outcome: "failed", reason: "no good" }], [{ id: "s-a", from: { node: "start", port: "out" }, to: { node: "a", port: "in" } }, { id: "a-b", from: { node: "a", port: "out" }, to: { node: "b", port: "in" } }, { id: "b-done", from: { node: "b", port: "out" }, to: { node: "done", port: "in" } }])

    const report = await replayRun(failing, events)

    expect(report.divergence).toBe("final status differs: recorded succeeded, replayed failed")
  })

  it("replays a recorded failure once, whatever the node's retry policy", async () => {
    const retry = { on: ["script"], maxAttempts: 3, intervalSec: 1, backoffRate: 1, maxDelaySec: 1 }
    const retried = flow([start, { ...script("a"), retry }, script("b"), end("done"), end("failed")], [{ id: "s-a", from: { node: "start", port: "out" }, to: { node: "a", port: "in" } }, { id: "a-b", from: { node: "a", port: "out" }, to: { node: "b", port: "in" } }, { id: "b-done", from: { node: "b", port: "out" }, to: { node: "done", port: "in" } }, { id: "run-failed", from: { node: "run", port: "error" }, to: { node: "failed", port: "in" } }])
    const { events, outcome } = await record(retried, { a: [{ kind: "failed", reason: "boom", cause: "script" }] })
    expect(events.filter(e => e.kind === "node.retrying")).toHaveLength(2)

    const report = await replayRun(retried, events)

    expect(report.divergence).toBeUndefined()
    expect(report.replayed).toEqual(["node start", "edge s-a #1", "node a", "run failed over", "edge run-failed #1", "node failed", `finished ${outcome.status}`])
  })

  it("replays what a Run spent, so a budget stops it at the same node", async () => {
    const spending = flow([start, { id: "a", type: "agent", label: "A", prompt: "p", budgetUsd: 1, output: { type: "object" }, ...at }, { id: "b", type: "agent", label: "B", prompt: "p", budgetUsd: 1, output: { type: "object" }, ...at }, end("done")], [{ id: "s-a", from: { node: "start", port: "out" }, to: { node: "a", port: "in" } }, { id: "a-b", from: { node: "a", port: "out" }, to: { node: "b", port: "in" } }, { id: "b-done", from: { node: "b", port: "out" }, to: { node: "done", port: "in" } }], 2)
    const { events, outcome } = await record(spending, { a: [out({}, 2)] })
    expect(outcome.status).toBe("stopped")

    const report = await replayRun(spending, events)

    expect(report.divergence).toBeUndefined()
    expect(report.replayed.at(-1)).toBe("finished stopped")
  })

  it("replays a Run under the limits it was given, so spend past the Flow's budget doesn't stop it", async () => {
    const { events, outcome } = await record(line(), { a: [out({}, 3)], b: [out({}, 3)] }, {}, { budgetUsd: 40 })
    expect(outcome.status).toBe("succeeded")

    const report = await replayRun(line(), events)

    expect(report.divergence).toBeUndefined()
    expect(report.replayed.at(-1)).toBe("finished succeeded")
  })

  it("replays a recorded failure once, whatever attempts the Run's limits gave the node", async () => {
    const guarded = flow([start, script("a"), script("b"), end("done"), end("failed")], [{ id: "s-a", from: { node: "start", port: "out" }, to: { node: "a", port: "in" } }, { id: "a-b", from: { node: "a", port: "out" }, to: { node: "b", port: "in" } }, { id: "b-done", from: { node: "b", port: "out" }, to: { node: "done", port: "in" } }, { id: "run-failed", from: { node: "run", port: "error" }, to: { node: "failed", port: "in" } }])
    const { events, outcome } = await record(guarded, { a: [{ kind: "failed", reason: "boom", cause: "script" }] }, {}, { budgetUsd: 40, nodes: { a: { maxAttempts: 3 } } })
    expect(events.filter(e => e.kind === "node.retrying")).toHaveLength(2)

    const report = await replayRun(guarded, events)

    expect(report.divergence).toBeUndefined()
    expect(report.replayed).toEqual(["node start", "edge s-a #1", "node a", "run failed over", "edge run-failed #1", "node failed", `finished ${outcome.status}`])
  })

  it("takes the timeout Edge of a node recorded as timed out", async () => {
    const ask = { id: "ask", type: "human", label: "Ask", channels: [{ type: "ui" }], question: "?", timeoutMin: 1, ...at }
    const asking = flow([start, ask, end("done"), end("late")], [{ id: "s-ask", from: { node: "start", port: "out" }, to: { node: "ask", port: "in" } }, { id: "ask-done", from: { node: "ask", port: "answered" }, to: { node: "done", port: "in" } }, { id: "ask-late", from: { node: "ask", port: "timeout" }, to: { node: "late", port: "in" } }])
    const { events } = await record(asking, { ask: [{ kind: "waiting", until: new Date(0) }] })
    expect(edges(events)).toEqual(["s-ask #1", "ask-late #1"])

    const report = await replayRun(asking, events)

    expect(report.divergence).toBeUndefined()
    expect(report.replayed).toEqual(report.recorded)
  })

  it("stops where a person stopped the recorded Run", async () => {
    const { events } = await record(line())
    // As fl0 stop leaves it: b was killed mid-run, and the Run finished stopped.
    const upTo = events.findIndex(e => e.kind === "node.finished" && e.nodeId === "b")
    const stopped = [...events.slice(0, upTo), { ...events[upTo]!, kind: "node.failed", reason: "killed" }, { ...events[upTo]!, kind: "run.finished", status: "stopped", reason: "stopped by sam" }] as Stamped[]

    const report = await replayRun(line(), stopped)

    expect(report.divergence).toBeUndefined()
    expect(report.replayed.at(-1)).toBe("finished stopped")
  })

  it("runs the other branches of a Run stopped while it waited for an answer, then stops", async () => {
    const ask = { id: "ask", type: "human", label: "Ask", channels: [{ type: "ui" }], question: "?", timeoutMin: 1, ...at }
    const asking = flow([start, ask, script("b"), end("done"), end("late")], [{ id: "s-ask", from: { node: "start", port: "out" }, to: { node: "ask", port: "in" } }, { id: "s-b", from: { node: "start", port: "out" }, to: { node: "b", port: "in" } }, { id: "b-done", from: { node: "b", port: "out" }, to: { node: "done", port: "in" } }, { id: "ask-late", from: { node: "ask", port: "timeout" }, to: { node: "late", port: "in" } }])
    const { events } = await record(asking, { ask: [{ kind: "waiting", until: new Date(0) }] })
    // As fl0 stop leaves a waiting Run: no answer and no timeout, only its finish.
    const upTo = events.findIndex(e => e.kind === "node.timed-out")
    const stopped = [...events.slice(0, upTo), { ...events[upTo]!, kind: "run.finished", status: "stopped", reason: "stopped by sam" }] as Stamped[]

    const report = await replayRun(asking, stopped)

    expect(report.divergence).toBeUndefined()
    expect(report.replayed).toEqual(["node start", "edge s-ask #1", "edge s-b #1", "node b", "edge b-done #1", "node done", "finished stopped"])
  })

  it("has nothing to replay for a Run that failed before any node ran, as one with no workspace", async () => {
    const { events } = await record(line())
    const unopened = [events[0]!, { ...events[0]!, kind: "run.finished", status: "failed", reason: "no workspace: gone" }] as Stamped[]

    expect(await replayRun(line(), unopened)).toEqual({ recorded: ["finished failed"], replayed: ["finished failed"] })
  })

  it("refuses a Run that hasn't finished", async () => {
    const { events } = await record(line())

    await expect(replayRun(line(), events.slice(0, -1))).rejects.toThrow("has not finished")
  })

  it("refuses a Run that was retried, as its path has two passes", async () => {
    const { events } = await record(line())
    const [started, ...rest] = events
    const id = started!.runId
    const failed = { ...rest.at(-1)!, kind: "run.finished", status: "failed", reason: "b failed" } as Stamped
    const retried = { ...started!, kind: "run.retried", from: "b", by: "alex" } as Stamped
    const retriedRun = [started!, ...rest.slice(0, -1), failed, retried, ...rest].map((e, i) => ({ ...e, seq: i + 1 })) as Stamped[]

    await expect(replayRun(line(), retriedRun)).rejects.toThrow(`run ${id} was retried, so its path has two passes; replay compares one`)
  })

  it("refuses a retried Run that hasn't finished again as not finished", async () => {
    const { events } = await record(line())
    const [started, ...rest] = events
    const failed = { ...rest.at(-1)!, kind: "run.finished", status: "failed", reason: "b failed" } as Stamped
    const retried = { ...started!, kind: "run.retried", from: "b", by: "alex" } as Stamped

    const going = [started!, ...rest.slice(0, -1), failed, retried].map((e, i) => ({ ...e, seq: i + 1 })) as Stamped[]

    await expect(replayRun(line(), going)).rejects.toThrow("has not finished")
  })
})
