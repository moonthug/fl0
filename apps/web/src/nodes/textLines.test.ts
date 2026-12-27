import { expect, it } from "vitest"
import { linesOf } from "./textLines.ts"

// With no canvas to measure with, a letter is 7px, so 70px holds ten.
it.each([
  ["", 1],
  ["Build", 1],
  ["Build it", 1],
  ["Build it now", 2],
  ["ten chars and more", 2],
  ["well-known", 1],
  ["very well-known", 2],
  ["abcdefghijklmno", 2],
])("wraps %j to %i lines", (text, lines) => expect(linesOf(text, 70)).toBe(lines))
