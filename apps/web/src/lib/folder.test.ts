import { describe, expect, it } from "vitest"
import { folderOf, tabTitle } from "./folder.ts"

describe("folderOf", () => {
  it.each([
    ["/home/sam/widgets", "/home/sam", { name: "widgets", path: "~/widgets" }],
    ["/home/sam/code/widgets/", "/home/sam", { name: "widgets", path: "~/code/widgets" }],
    ["/home/sam", "/home/sam", { name: "sam", path: "~" }],
    // A folder whose name only starts like home's is not in it.
    ["/home/samuel/widgets", "/home/sam", { name: "widgets", path: "/home/samuel/widgets" }],
    ["/srv/widgets", "/home/sam", { name: "widgets", path: "/srv/widgets" }],
    ["/srv/widgets", undefined, { name: "widgets", path: "/srv/widgets" }],
    ["C:\\Users\\sam\\widgets", "C:\\Users\\sam", { name: "widgets", path: "~\\widgets" }],
    ["/", "/home/sam", { name: "/", path: "/" }],
  ])("%s against %s", (dir, home, folder) => {
    expect(folderOf(dir, home)).toEqual(folder)
  })
})

describe("tabTitle", () => {
  it("leads with the folder's name, so tabs differ where they're cut off", () => {
    expect(tabTitle({ name: "widgets", path: "~/widgets" })).toBe("widgets · fl0")
    expect(tabTitle()).toBe("fl0")
  })
})
