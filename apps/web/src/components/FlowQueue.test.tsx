import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { QueueList } from "./FlowQueue.tsx"

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()

describe("QueueList", () => {
  const html = renderToStaticMarkup(
    <QueueList
      flowId="ticket-to-pr"
      answer={{
        queue: {
          ready: [{ key: "PROJ-12", title: "Add retry to the importer" }, { key: "PROJ-15", title: "Show the import progress", url: "https://plan.example.com/browse/PROJ-15" }],
          skipped: [
            { key: "PROJ-16", title: "Cancel an import", hold: { kind: "blocked", by: [{ key: "PROJ-15", url: "https://plan.example.com/browse/PROJ-15" }, { key: "PROJ-14" }] } },
            { key: "PROJ-9", title: "Old idea", hold: { kind: "label", label: "parked" } },
          ],
        },
      }}
    />,
  )

  it("lists the ready tickets numbered in queue order, then the held ones", () => {
    expect(text(html)).toMatch(/^Up next 1 PROJ-12 Add retry to the importer 2 PROJ-15 Show the import progress .*PROJ-16 Cancel an import .*PROJ-9 Old idea/)
  })

  it("marks a blocked ticket with a lock and a badge whose blockers' keys link to them", () => {
    expect(html).toContain("🔒")
    expect(text(html)).toContain("blocked by PROJ-15 PROJ-14")
    expect(html).toContain('href="https://plan.example.com/browse/PROJ-15"')
    // A blocker the board gave no address for links to its Logs in fl0.
    expect(html).toContain('href="#/runs?flow=ticket-to-pr&amp;q=PROJ-14"')
  })

  it("marks a ticket a label holds with a pause and a badge of the label", () => {
    expect(html).toContain("⏸")
    expect(html).toMatch(/badge[^"]*">parked</)
  })

  it("says the queue is empty when nothing is in it", () => {
    expect(text(renderToStaticMarkup(<QueueList flowId="f" answer={{ queue: { ready: [], skipped: [] } }} />))).toBe("Up next Queue empty")
  })

  it("shows a board it can't read as an error in place", () => {
    const failed = renderToStaticMarkup(<QueueList flowId="f" answer={{ error: "itsaplan get_project failed (502)" }} />)
    expect(text(failed)).toBe("Up next itsaplan get_project failed (502)")
    expect(failed).toContain("text-error")
  })

  describe("a ready ticket that stacks on its blocker's PR", () => {
    const stacked = renderToStaticMarkup(
      <QueueList
        flowId="ticket-to-pr"
        answer={{
          queue: {
            ready: [{ key: "PROJ-16", title: "Add an Export button", stacksOn: { key: "PROJ-15", url: "https://plan.example.com/browse/PROJ-15", pr: 1 } }],
            skipped: [{ key: "PROJ-19", title: "Schedule exports", hold: { kind: "blocked", by: [{ key: "PROJ-16" }] } }],
          },
        }}
      />,
    )
    const rows = stacked.split("<li ").slice(1).map(row => `<li ${row}`)

    it("stays numbered in Up next, with a stacks-on badge whose key links to the blocker, and no lock", () => {
      expect(text(rows[0]!)).toMatch(/^1 PROJ-16 Add an Export button ⤴ stacks on PROJ-15/)
      expect(rows[0]).toContain('href="https://plan.example.com/browse/PROJ-15"')
      expect(rows[0]).not.toContain("🔒")
    })

    it("leaves a blocked row its lock", () => {
      expect(rows[1]).toContain("🔒")
      expect(text(rows[1]!)).toContain("blocked by PROJ-16")
      expect(rows[1]).not.toContain("stacks on")
    })

    it("links a blocker the board gave no address for to its Logs in fl0", () => {
      const bare = renderToStaticMarkup(<QueueList flowId="f" answer={{ queue: { ready: [{ key: "PROJ-16", title: "t", stacksOn: { key: "PROJ-15", pr: 1 } }], skipped: [] } }} />)
      expect(bare).toContain('href="#/runs?flow=f&amp;q=PROJ-15"')
    })
  })

  it("shows nothing for a Flow no queue starts", () => {
    expect(renderToStaticMarkup(<QueueList flowId="f" answer={{ queue: null }} />)).toBe("")
  })
})
