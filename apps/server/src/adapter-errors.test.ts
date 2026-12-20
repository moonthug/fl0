import { expect, it, vi } from "vitest"
import { AdapterErrors } from "./adapter-errors.ts"

it("prints an adapter's poll error as before until something listens, then hands it to the listener", () => {
  const print = vi.fn()
  const errors = new AdapterErrors(print)
  errors.report("itsaplan", "issue.queue", new Error("502 Bad Gateway"))
  expect(print).toHaveBeenCalledWith("itsaplan issue.queue: 502 Bad Gateway")

  const heard: string[] = []
  const off = errors.listen((adapter, source, error) => heard.push(`${adapter} ${source} ${(error as Error).message}`))
  errors.report("github", "trigger", new Error("rate limited"))
  expect(heard).toEqual(["github trigger rate limited"])
  expect(print).toHaveBeenCalledTimes(1)

  off()
  errors.report("github", "trigger", "down")
  expect(print).toHaveBeenLastCalledWith("github trigger: down")
})
