import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { HumanAnswer } from "@fl0/graph"
import { fakePlan } from "./fake.test-helper.ts"
import { createItsaplan } from "./index.ts"

const INTERVAL = 5

function setup() {
  const fake = fakePlan()
  const errors: unknown[] = []
  const adapter = createItsaplan({ client: async () => fake.client, pollIntervalSec: INTERVAL, onError: (_, e) => errors.push(e) })
  const channel = adapter.channels!.itsaplan!
  const answers: [unknown, HumanAnswer, string][] = []
  const ask = (key: string, question = "Which column?") =>
    channel.ask({ runId: "r1", nodeId: "n1", question, config: channel.config.parse({ key }) }) as Promise<{ issueId: number; commentId: number }>
  const listen = (refs: unknown[]) => channel.listen(refs, (ref, body, by) => answers.push([ref, body, by]))
  const poll = () => vi.advanceTimersByTimeAsync(INTERVAL * 1000)
  return { fake, channel, answers, ask, listen, poll, errors }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe("itsaplan channel", () => {
  it("asks with a comment on the ticket, as fl0's user, and refs the issue and comment", async () => {
    const { fake, ask } = setup()
    const issue = fake.add({ title: "t" })
    const ref = await ask("TST-1")
    const posted = fake.calls.filter(c => c.tool === "add_comment")
    expect(posted).toHaveLength(1)
    expect(posted[0]!.args.issueId).toBe(issue.id)
    expect(posted[0]!.args).not.toHaveProperty("author")
    const body = String(posted[0]!.args.body)
    expect(body).toContain("Which column?")
    expect(body.endsWith("Reply on this ticket to answer.")).toBe(true)
    const activity = (await fake.client.call("list_issue_activity", { issueId: issue.id })) as { items: { id: number; actorName: string }[] }
    expect(ref).toEqual({ issueId: issue.id, commentId: activity.items[0]!.id, by: "fl0 Bot" })
    expect(activity.items[0]!.actorName).toBe("fl0 Bot")
  })

  it("lists the choices in the comment, and still takes a typed reply", async () => {
    const { fake, channel, listen, poll, answers } = setup()
    const issue = fake.add({ title: "t" })
    const ref = await channel.ask({ runId: "r1", nodeId: "n1", question: "Which column?", options: { kind: "choice", choices: ["Ready", "Blocked"] }, config: { key: "TST-1" } })
    const body = String(fake.calls.find(c => c.tool === "add_comment")!.args.body)
    expect(body).toBe("Which column?\n\nReply with one of: Ready, Blocked\n\nReply on this ticket to answer.")
    const stop = listen([ref])
    await fake.comment(issue, "Ready")
    await poll()
    expect(answers).toEqual([[ref, "Ready", "alex"]])
    stop()
  })

  it("reads a form's reply into an object by field name, listing the fields by name", async () => {
    const { fake, channel, listen, poll, answers } = setup()
    const issue = fake.add({ title: "t" })
    const options = { kind: "form" as const, fields: [{ name: "column", label: "Column", choices: ["Ready", "Blocked"] }] }
    const ref = await channel.ask({ runId: "r1", nodeId: "n1", question: "Where?", options, config: { key: "TST-1" } })
    expect(String(fake.calls.find(c => c.tool === "add_comment")!.args.body)).toBe("Where?\n\nReply with one line per field, as name: value\n- column: Column, one of: Ready, Blocked\n\nReply on this ticket to answer.")
    const stop = listen([ref])
    await fake.comment(issue, "column: blocked")
    await poll()
    expect(answers).toEqual([[ref, { column: "Blocked" }, "alex"]])
    stop()
  })

  it("leaves a form open on a comment it can't read, replying once with what's wrong, and takes a later one", async () => {
    const { fake, channel, listen, poll, answers } = setup()
    const issue = fake.add({ title: "t" })
    const options = { kind: "form" as const, fields: [{ name: "column", label: "Column", choices: ["Ready", "Blocked"] }] }
    const ref = await channel.ask({ runId: "r1", nodeId: "n1", question: "Where?", options, config: { key: "TST-1" } })
    const stop = listen([ref])
    const replies = () => fake.calls.filter(c => c.tool === "add_comment" && c.args.replyToId !== undefined).map(c => c.args.body)

    await fake.comment(issue, "column: Done")
    await poll()
    await poll()
    expect(answers).toEqual([])
    expect(replies()).toEqual(["Couldn't read that: column must be one of: Ready, Blocked. Reply with one line per field, as name: value."])

    await fake.comment(issue, "column: ready")
    await poll()
    expect(answers).toEqual([[ref, { column: "Ready" }, "alex"]])
    stop()
  })

  it("tells a form comment it can't read even when fl0 comments elsewhere on the ticket before the poll", async () => {
    const { fake, channel, listen, poll, answers } = setup()
    const issue = fake.add({ title: "t" })
    const options = { kind: "form" as const, fields: [{ name: "column", label: "Column", choices: ["Ready", "Blocked"] }] }
    const ref = await channel.ask({ runId: "r1", nodeId: "n1", question: "Where?", options, config: { key: "TST-1" } })
    const stop = listen([ref])
    const told = () => fake.calls.filter(c => c.tool === "add_comment" && c.args.body !== undefined && String(c.args.body).startsWith("Couldn't read that"))

    await fake.comment(issue, "column: Done")
    await fake.client.call("add_comment", { issueId: issue.id, body: "Another Run asking" })
    await poll()
    await poll()
    expect(told()).toHaveLength(1)
    expect(answers).toEqual([])
    stop()
  })

  it("reads back fl0's user when add_comment doesn't say who posted", async () => {
    const { fake, ask } = setup()
    fake.add({ title: "t" })
    const call = fake.client.call
    fake.client.call = async (tool, args) => {
      const result = await call(tool, args)
      if (tool !== "add_comment") return result
      const { actorName: _, ...rest } = result as Record<string, unknown>
      return rest
    }
    expect(await ask("TST-1")).toMatchObject({ by: "fl0 Bot" })
  })

  it("is answered by a person's comment after the question, once", async () => {
    const { fake, ask, listen, poll, answers } = setup()
    const issue = fake.add({ title: "t" })
    const ref = await ask("TST-1")
    const stop = listen([ref])
    await poll()
    expect(answers).toEqual([])
    await fake.comment(issue, "The Ready one.")
    await poll()
    expect(answers).toEqual([[ref, "The Ready one.", "alex"]])
    await fake.comment(issue, "Actually, Blocked.")
    await poll()
    await poll()
    expect(answers).toHaveLength(1)
    stop()
  })

  it("is still answered once more than a page of comments follows the question", async () => {
    const { fake, ask, listen, poll, answers } = setup()
    const issue = fake.add({ title: "t" })
    const ref = await ask("TST-1")
    const stop = listen([ref])
    for (let n = 1; n <= 60; n++) await fake.client.call("add_comment", { issueId: issue.id, body: `fl0 note ${n}` })
    await poll()
    expect(answers).toEqual([])
    await fake.comment(issue, "Ready.")
    await poll()
    expect(answers).toEqual([[ref, "Ready.", "alex"]])
    stop()
  })

  it("counts a reply to the question as an answer", async () => {
    const { fake, ask, listen, poll, answers } = setup()
    const issue = fake.add({ title: "t" })
    const ref = await ask("TST-1")
    const stop = listen([ref])
    await fake.comment(issue, "Ready.", { author: "sam", replyToId: ref.commentId })
    await poll()
    expect(answers).toEqual([[ref, "Ready.", "sam"]])
    stop()
  })

  it("ignores fl0's own comments, the question, and older comments edited later", async () => {
    const { fake, ask, listen, poll, answers } = setup()
    const issue = fake.add({ title: "t" })
    const old = (await fake.comment(issue, "an old remark")) as { id: number }
    const ref = await ask("TST-1")
    const stop = listen([ref])
    fake.edit(old.id, "an old remark, edited")
    await fake.client.call("add_comment", { issueId: issue.id, body: "Started by fl0." })
    await poll()
    await poll()
    expect(answers).toEqual([])
    await fake.comment(issue, "Ready.")
    await poll()
    expect(answers).toEqual([[ref, "Ready.", "alex"]])
    stop()
  })

  it("closes with the note as a reply to the question", async () => {
    const { fake, ask, channel } = setup()
    const issue = fake.add({ title: "t" })
    const ref = await ask("TST-1")
    await channel.close(JSON.parse(JSON.stringify(ref)), "Answered on rocketchat by bob: yes")
    expect(fake.calls.at(-1)).toEqual({
      tool: "add_comment",
      args: { issueId: issue.id, body: "Answered on rocketchat by bob: yes", replyToId: ref.commentId },
    })
  })

  it("sends each answer to the question on its own ticket", async () => {
    const { fake, ask, listen, poll, answers } = setup()
    const one = fake.add({ title: "one" })
    const two = fake.add({ title: "two" })
    const ref1 = await ask("TST-1", "first?")
    const ref2 = await ask("TST-2", "second?")
    const stop = listen([ref1, ref2])
    await fake.comment(two, "answer two", { author: "sam" })
    await poll()
    expect(answers).toEqual([[ref2, "answer two", "sam"]])
    await fake.comment(one, "answer one")
    await poll()
    expect(answers).toEqual([[ref2, "answer two", "sam"], [ref1, "answer one", "alex"]])
    stop()
  })

  it("stops polling once stopped", async () => {
    const { fake, ask, listen, poll } = setup()
    fake.add({ title: "t" })
    const ref = await ask("TST-1")
    const stop = listen([ref])
    await poll()
    stop()
    const polls = () => fake.calls.filter(c => c.tool === "list_issue_activity").length
    const before = polls()
    await poll()
    await poll()
    expect(polls()).toBe(before)
  })

  it("reports a failed poll and keeps polling", async () => {
    const { fake, ask, listen, poll, errors, answers } = setup()
    const issue = fake.add({ title: "t" })
    const ref = await ask("TST-1")
    const call = fake.client.call
    fake.client.call = async (tool, args) => {
      if (tool === "list_issue_activity") throw new Error("itsaplan list_issue_activity failed (500): boom")
      return call(tool, args)
    }
    const stop = listen([ref])
    await poll()
    expect(errors).toHaveLength(1)
    fake.client.call = call
    await fake.comment(issue, "Ready.")
    await poll()
    expect(answers).toEqual([[ref, "Ready.", "alex"]])
    stop()
  })
})
