import { expect, it } from "vitest"
import { refIn } from "./questions.ts"

it("finds the ticket or pull request a Run's title starts with, and none in a Flow's own title", () => {
  expect(refIn("PROJ-12 Retry uploads")).toBe("PROJ-12")
  expect(refIn("#41 fix/login")).toBe("#41")
  for (const title of ["Acme report", "PROJ-12th", "cron */15 * * * *", undefined]) expect(refIn(title)).toBeUndefined()
})
