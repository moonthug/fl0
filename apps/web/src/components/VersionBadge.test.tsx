import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { VersionBadge } from "./VersionBadge.tsx"

describe("VersionBadge", () => {
  it("shows the version alone while it is the newest", () => {
    const html = renderToStaticMarkup(<VersionBadge info={{ version: "v0.78" }} />)
    expect(html).toContain("v0.78")
    expect(html).not.toContain("<a")
  })

  it("links an icon to a newer release, and says how to get it", () => {
    const html = renderToStaticMarkup(<VersionBadge info={{ version: "v0.78", latest: "v0.79", url: "https://example.invalid/v0.79" }} />)
    expect(html).toContain('href="https://example.invalid/v0.79"')
    expect(html).toContain('aria-label="v0.79 is out: run fl0 release, then restart fl0"')
    expect(html).toContain("<svg")
  })

  it("shows nothing before the server answers, or in a development checkout", () => {
    expect(renderToStaticMarkup(<VersionBadge />)).toBe("")
    expect(renderToStaticMarkup(<VersionBadge info={{}} />)).toBe("")
  })
})
