import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { FolderBadge } from "./FolderBadge.tsx"

describe("FolderBadge", () => {
  it("shows the folder's name with a folder icon, and its whole path as the tooltip", () => {
    const html = renderToStaticMarkup(<FolderBadge folder={{ name: "widgets", path: "~/code/widgets" }} />)

    expect(html).toContain('data-tip="~/code/widgets"')
    expect(html).toContain('aria-label="Folder ~/code/widgets"')
    expect(html).toContain("lucide-folder")
    expect(html.replace(/<svg.*?<\/svg>/g, "").replace(/<[^>]+>/g, "")).toBe("widgets")
  })

  it("can be focused, so the path shows from the keyboard too", () => {
    expect(renderToStaticMarkup(<FolderBadge folder={{ name: "widgets", path: "~/widgets" }} />)).toContain('tabindex="0"')
  })

  it("shows nothing until the folder is known", () => {
    expect(renderToStaticMarkup(<FolderBadge />)).toBe("")
  })
})
