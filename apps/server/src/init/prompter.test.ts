import { PassThrough } from "node:stream"
import { describe, expect, it, vi } from "vitest"
import { Interrupted, ttyPrompter } from "./prompter.ts"

// A prompter on streams; as a terminal, readline echoes each key typed, as it does for a person.
function streams(terminal = false) {
  const input = Object.assign(new PassThrough(), terminal ? { isTTY: true, setRawMode: () => {} } : {})
  const output = new PassThrough()
  let shown = ""
  output.on("data", chunk => (shown += String(chunk)))
  const onStop = vi.fn()
  const prompter = ttyPrompter(input, output, onStop)

  return { input, prompter, onStop, shown: () => shown }
}

const tick = () => new Promise(resolve => setTimeout(resolve, 10))

describe("ttyPrompter", () => {
  it("never shows a secret as it is typed", async () => {
    const { input, prompter, shown } = streams(true)
    const answer = prompter.secret("itsaplan token")
    await tick()
    for (const key of "s3cret-value") input.write(key)
    input.write("\r")

    expect(await answer).toBe("s3cret-value")
    expect(shown()).toContain("itsaplan token")
    expect(shown()).not.toContain("s3cret")
  })

  it("keeps a secret that is set when the answer is Enter, without showing it", async () => {
    const { input, prompter, shown } = streams()
    const answer = prompter.secret("itsaplan token", { hasValue: true })
    input.write("\n")

    expect(await answer).toBe("")
    expect(shown()).toContain("Enter keeps it")
  })

  it("takes numbers separated by commas for several choices, and none for no choice", async () => {
    const { input, prompter } = streams()
    const options = [{ value: "github", label: "github" }, { value: "itsaplan", label: "itsaplan" }, { value: "rocketchat", label: "rocketchat" }]

    input.write("1,3\n")
    expect(await prompter.choose("Adapters", options, { multi: true })).toEqual(["github", "rocketchat"])
    input.write("none\n")
    expect(await prompter.choose("Adapters", options, { multi: true, defaults: ["github"] })).toEqual([])
    input.write("\n")
    expect(await prompter.choose("Adapters", options, { multi: true, defaults: ["itsaplan"] })).toEqual(["itsaplan"])
  })

  it("asks a choice again when the number is not one of them", async () => {
    const { input, prompter, shown } = streams()
    const options = [{ value: "~/.claude", label: "~/.claude" }, { value: "other", label: "another folder" }]
    input.write("9\n2\n")

    expect(await prompter.choose("Claude settings folder", options)).toEqual(["other"])
    expect(shown()).toContain("pick a number from 1 to 2")
  })

  it("takes an answer, or the default on Enter", async () => {
    const { input, prompter } = streams()
    input.write("acme/gadgets\n\n")

    expect(await prompter.ask("github repo", { default: "acme/widgets" })).toBe("acme/gadgets")
    expect(await prompter.ask("github repo", { default: "acme/widgets" })).toBe("acme/widgets")
  })

  it("stops with Interrupted when the input ends", async () => {
    const { input, prompter } = streams()
    const answer = prompter.ask("github repo")
    input.end()

    await expect(answer).rejects.toBeInstanceOf(Interrupted)
    await expect(prompter.confirm("Go round github again", true)).rejects.toBeInstanceOf(Interrupted)
  })

  it("stops with Interrupted on Ctrl-C at a question", async () => {
    const { input, prompter, onStop } = streams(true)
    const answer = prompter.ask("github repo")
    await tick()
    input.write("\x03")

    await expect(answer).rejects.toBeInstanceOf(Interrupted)
    expect(onStop).not.toHaveBeenCalled()
  })

  it("ends init on Ctrl-C between questions, as while an adapter check runs", async () => {
    const { input, prompter, onStop } = streams(true)
    input.write("acme/gadgets\r")
    await prompter.ask("github repo")
    input.write("\x03")
    await tick()

    expect(onStop).toHaveBeenCalledOnce()
  })
})
