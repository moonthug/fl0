import { PassThrough } from "node:stream"
import { stripVTControlCharacters } from "node:util"
import { describe, expect, it } from "vitest"
import { clackPrompter, Interrupted } from "./prompter.ts"

const DOWN = "\x1b[B"

// Clack on streams that stand in for a terminal.
function terminal() {
  const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => {} })
  const output = Object.assign(new PassThrough(), { columns: 100, rows: 40, isTTY: true })
  let shown = ""
  output.on("data", chunk => (shown += String(chunk)))
  const type = async (...keys: string[]) => {
    for (const key of keys) {
      await new Promise(resolve => setTimeout(resolve, 10))
      input.write(key)
    }
  }

  return { prompter: clackPrompter({ input, output }), type, shown: () => stripVTControlCharacters(shown) }
}

describe("clackPrompter", () => {
  it("never shows a secret as it is typed", async () => {
    const { prompter, type, shown } = terminal()
    const answer = prompter.secret("itsaplan API key", { hint: "Make one in settings" })
    await type(..."s3cret-value", "\r")

    expect(await answer).toBe("s3cret-value")
    expect(shown()).toContain("itsaplan API key")
    expect(shown()).toContain("Make one in settings")
    expect(shown()).not.toContain("s3c")
  })

  it("picks an option with the arrow keys, starting from the default", async () => {
    const { prompter, type } = terminal()
    const options = ["yes", "change", "cancel"].map(value => ({ value, label: value }))
    const answer = prompter.select("Set up fl0?", options, "change")
    await type(DOWN, "\r")

    expect(await answer).toBe("cancel")
  })

  it("asks again until an answer is right", async () => {
    const { prompter, type, shown } = terminal()
    const answer = prompter.ask("GitHub App id", { validate: v => (/^\d+$/.test(v) ? undefined : "is not a number") })
    await type("x", "\r", "\x7f", "7", "\r")

    expect(await answer).toBe("7")
    expect(shown()).toContain("is not a number")
  })

  it("starts from the value there is, and takes an empty answer", async () => {
    const { prompter, type } = terminal()
    const kept = prompter.ask("GitHub Repo", { initial: "acme/widgets" })
    await type("\r")
    expect(await kept).toBe("acme/widgets")

    const empty = prompter.ask("GitHub App id")
    await type("\r")
    expect(await empty).toBe("")
  })

  it.each([
    ["ask", (p: ReturnType<typeof clackPrompter>) => p.ask("GitHub Repo")],
    ["secret", (p: ReturnType<typeof clackPrompter>) => p.secret("itsaplan API key")],
    ["select", (p: ReturnType<typeof clackPrompter>) => p.select("Settings", [{ value: "save", label: "Save" }], "save")],
    ["confirm", (p: ReturnType<typeof clackPrompter>) => p.confirm("Copy the Runs?", true)],
  ])("stops with Interrupted on Ctrl-C: %s", async (_, ask) => {
    const { prompter, type } = terminal()
    const answer = ask(prompter)
    const stopped = expect(answer).rejects.toBeInstanceOf(Interrupted)
    await type("\x03")

    await stopped
  })
})
