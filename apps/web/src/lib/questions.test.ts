import { describe, expect, it } from "vitest"
import { alsoAskedOn, formAnswer, ledTo, pendingQuestions, splitSubject, timeLeft } from "./questions.ts"

const waiting = (runId: string, nodeId: string, question = "Ship it?") => ({ kind: "node.waiting", runId, nodeId, until: "2026-12-10T14:00:00.000Z", question })

describe("pendingQuestions", () => {
  it("lists each node whose last event is node.waiting, with its question", () => {
    expect(pendingQuestions({ r1: [{ kind: "node.started", runId: "r1", nodeId: "ask" }, waiting("r1", "ask")] })).toEqual([
      { runId: "r1", nodeId: "ask", question: "Ship it?", until: "2026-12-10T14:00:00.000Z", asks: [] },
    ])
  })

  it("drops a question once it is answered, timed out, or its run has finished", () => {
    expect(pendingQuestions({
      a: [waiting("a", "ask"), { kind: "node.answered", runId: "a", nodeId: "ask" }],
      t: [waiting("t", "ask"), { kind: "node.timed-out", runId: "t", nodeId: "ask" }],
      f: [waiting("f", "ask"), { kind: "run.finished", runId: "f" }],
    })).toEqual([])
  })

  it("asks again in a Run retried after it finished, and drops the waits from before the retry", () => {
    expect(pendingQuestions({
      r: [waiting("r", "old"), { kind: "run.finished", runId: "r" }, { kind: "run.retried", runId: "r" }, { kind: "node.started", runId: "r", nodeId: "ask" }, waiting("r", "ask")],
    }).map(q => q.nodeId)).toEqual(["ask"])
    expect(pendingQuestions({
      r: [{ kind: "run.finished", runId: "r" }, { kind: "run.retried", runId: "r" }, waiting("r", "ask"), { kind: "run.finished", runId: "r" }],
    })).toEqual([])
  })
})

describe("the wait a question shows", () => {
  // Sent with the answer, so the server refuses it once the Node has moved on to a later wait.
  it("carries the seq of the node.waiting it shows", () => {
    const events = [
      { kind: "node.waiting", runId: "r", seq: 4, nodeId: "ask", question: "?", until: "" },
      { kind: "node.finished", runId: "r", seq: 5, nodeId: "ask" },
      { kind: "node.waiting", runId: "r", seq: 9, nodeId: "ask", question: "again?", until: "" },
    ]

    expect(pendingQuestions({ r: events }).map(q => q.wait)).toEqual([9])
  })
})

describe("where else a question was asked", () => {
  it("carries the asks from node.waiting, and names every channel but the canvas", () => {
    const asks = [{ channel: "ui", ref: {} }, { channel: "rocketchat", ref: { event: "$1" } }, { channel: "itsaplan", ref: { key: "FL0-1" } }]
    const [q] = pendingQuestions({ r: [{ ...waiting("r", "ask"), asks }, { kind: "channel.failed", runId: "r", nodeId: "ask" }] })

    expect(q?.asks).toEqual(asks)
    expect(alsoAskedOn(q!)).toEqual(["rocketchat", "itsaplan"])
    expect(alsoAskedOn({ ...q!, asks: [{ channel: "ui", ref: {} }] })).toEqual([])
  })
})

describe("answer options", () => {
  it("carries the options from node.waiting, and none for free text", () => {
    const options = { kind: "choice" as const, choices: ["ship", "hold"] }
    const [q] = pendingQuestions({ r: [{ ...waiting("r", "ask"), options }] })

    expect(q?.options).toEqual(options)
    expect(pendingQuestions({ r: [waiting("r", "ask")] })[0]).not.toHaveProperty("options")
  })

  it("builds a form's answer from its fields, starting each field with choices on its first", () => {
    const fields = [{ name: "env", label: "Env", choices: ["dev", "prod"] }, { name: "note", label: "Note" }]

    expect(formAnswer(fields, {})).toEqual({ env: "dev", note: "" })
    expect(formAnswer(fields, { env: "prod", note: "x", stale: "y" })).toEqual({ env: "prod", note: "x" })
  })
})

describe("what the dock shows", () => {
  const q = pendingQuestions({ r: [waiting("r", "ask")] })[0]!
  const at = (iso: string) => new Date(iso).getTime()

  it("gives the time left as minutes, or hours and minutes, and urgent under 15 minutes", () => {
    expect(timeLeft(q, at("2026-12-10T13:18:00.000Z"))).toEqual({ label: "42m", urgent: false })
    expect(timeLeft(q, at("2026-12-10T11:55:00.000Z"))).toEqual({ label: "2h 5m", urgent: false })
    expect(timeLeft(q, at("2026-12-10T12:00:00.000Z"))).toEqual({ label: "2h", urgent: false })
    expect(timeLeft(q, at("2026-12-10T13:52:00.000Z"))).toEqual({ label: "8m", urgent: true })
    expect(timeLeft(q, at("2026-12-10T15:00:00.000Z"))).toEqual({ label: "0m", urgent: true })
  })

  it("splits a subject into its ticket key and title", () => {
    expect(splitSubject("PROJ-12 Retry uploads on timeout")).toEqual({ key: "PROJ-12", title: "Retry uploads on timeout" })
    expect(splitSubject("Nightly build")).toEqual({ title: "Nightly build" })
    expect(splitSubject(undefined)).toEqual({})
  })

  it("finds what led to the question: the last text of the Node that finished just before it, or else its output", () => {
    const ev = (kind: string, nodeId: string, more = {}) => ({ kind, runId: "r", nodeId, ...more })
    const events = [
      ev("node.started", "plan"), ev("node.log", "plan", { entry: { kind: "text", text: "planned" } }), ev("node.finished", "plan"),
      ev("node.started", "review"), ev("node.log", "review", { entry: { kind: "text", text: "first" } }), ev("node.log", "review", { entry: { kind: "text", text: "**Approved**" } }),
      ev("node.log", "review", { entry: { kind: "tool", tool: "Bash", input: "ls" } }), ev("node.finished", "review"),
      ev("node.started", "ask"), waiting("r", "ask"),
    ]

    expect(ledTo(events, q)).toBe("**Approved**")
    expect(ledTo([ev("node.finished", "build", { output: "built" }), ev("node.started", "ask")], q)).toBe("built")
    expect(ledTo([ev("node.finished", "build", { output: { ok: 1 } }), ev("node.started", "ask")], q)).toBe('{\n  "ok": 1\n}')
    expect(ledTo([ev("node.finished", "check", { output: { exitCode: 0, stdout: "2 findings", durationMs: 9 } }), ev("node.started", "ask")], q)).toBe("2 findings")
    expect(ledTo([ev("node.finished", "check", { output: { exitCode: 0, stdout: "" } }), ev("node.started", "ask")], q)).toBe('{\n  "exitCode": 0,\n  "stdout": ""\n}')
    expect(ledTo([ev("node.started", "ask"), waiting("r", "ask")], q)).toBeUndefined()
    expect(ledTo([ev("node.finished", "old", { output: "x" }), { kind: "run.retried", runId: "r" }, ev("node.started", "ask")], q)).toBeUndefined()
  })
})
