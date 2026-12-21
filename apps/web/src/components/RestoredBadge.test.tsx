import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { RestoredBadge } from "./RestoredBadge.tsx"

describe("RestoredBadge", () => {
  const html = renderToStaticMarkup(<RestoredBadge version={12} />)

  it("reads restored from the version, in full", () => {
    expect(html.replace(/<[^>]+>/g, "")).toBe("restored from v12")
  })

  it("never truncates or shrinks, so the text stays whole in a crowded header", () => {
    expect(html).toContain("shrink-0")
    expect(html).toContain("whitespace-nowrap")
    expect(html).not.toContain("truncate")
  })
})
