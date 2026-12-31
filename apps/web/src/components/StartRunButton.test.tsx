// @vitest-environment happy-dom
import type { Flow } from "@fl0/graph"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { StartRunButton, startBlock, triggerKeys } from "./StartRunButton.tsx"

const api = vi.hoisted(() => ({ start: vi.fn() }))
vi.mock("../lib/api.ts", () => ({ api }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const flow = {
  id: "ticket", name: "Ticket to PR", version: 18, policy: { budgetUsd: 13 },
  nodes: [
    { id: "start", type: "trigger", label: "Ticket ready", source: "manual" },
    { id: "build", type: "agent", label: "Build", budgetUsd: 2, prompt: "Build {{trigger.issue.key}}: {{ trigger.issue.title }} in {{trigger.repo}}" },
    { id: "review", type: "agent", label: "Code review", budgetUsd: 2, retry: { maxAttempts: 3 }, prompt: "Review {{trigger.issue.key}}" },
    { id: "done", type: "end", label: "Done" },
  ],
  edges: [],
} as unknown as Flow

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  location.hash = ""
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  api.start.mockResolvedValue({ ok: true, runId: "r9" })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.clearAllMocks()
})

const button = (name: string) => [...host.querySelectorAll("button")].find(b => b.textContent?.includes(name)) as HTMLButtonElement
const field = (label: string) => host.querySelector(`[aria-label="${label}"]`) as HTMLInputElement
const type = (el: HTMLInputElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value)
    el.dispatchEvent(new Event("input", { bubbles: true }))
  })
const open = () => {
  act(() => root.render(<StartRunButton flow={flow} />))
  act(() => button("Start Run").click())
}

describe("triggerKeys", () => {
  it("lists what the Flow reads from its trigger, once each", () => {
    expect(triggerKeys(flow)).toEqual(["issue.key", "issue.title", "repo"])
  })

  it("takes an adapter trigger's known fields from its schema first, then any other the Flow reads", () => {
    const adapter = { ...flow, nodes: [{ id: "start", type: "trigger", label: "Ticket ready", source: "adapter", adapter: "tracker", event: "issue.queue" }, ...flow.nodes.slice(1)] } as unknown as Flow
    const outputs = { tracker: { ops: {}, triggers: { "issue.queue": { type: "object", properties: { issue: { type: "object", properties: { key: { type: "string" }, url: { type: "string" } } } } } } } }

    expect(triggerKeys(adapter, outputs)).toEqual(["issue.key", "issue.url", "issue.title", "repo"])
  })
})

describe("startBlock", () => {
  it("says why a Flow can't be started: its issues first, then unsaved changes", () => {
    expect(startBlock({ issues: 2, dirty: true })).toBe("Fix the Flow's 2 issues before starting a Run")
    expect(startBlock({ issues: 0, dirty: true })).toBe("Save the Flow before starting a Run")
    expect(startBlock({ issues: 0, dirty: false })).toBeUndefined()
  })
})

describe("StartRunButton", () => {
  it("is disabled with the reason on hover", () => {
    act(() => root.render(<StartRunButton flow={flow} blocked="Save the Flow before starting a Run" />))

    expect(button("Start Run").disabled).toBe(true)
    expect(button("Start Run").closest("[title]")?.getAttribute("title")).toBe("Save the Flow before starting a Run")
  })

  it("posts the trigger data and the limits, and goes to the new Run", async () => {
    open()
    expect([...host.querySelectorAll<HTMLInputElement>('input[aria-label="Key"]')].map(i => i.value)).toEqual(["issue.key", "issue.title", "repo"])
    await type(field("Value of issue.key"), "PROJ-12")
    await type(field("Value of repo"), "acme/widgets")
    await type(field("Run budget"), "20")
    await type(field("Node budget"), "8")
    await type(field("Attempts"), "4")
    await act(async () => host.querySelector<HTMLButtonElement>('dialog button[type="submit"]')!.click())

    expect(api.start).toHaveBeenCalledWith("ticket", {
      trigger: { issue: { key: "PROJ-12" }, repo: "acme/widgets" },
      limits: { budgetUsd: 20, nodes: { build: { budgetUsd: 8 }, review: { maxAttempts: 4 } } },
    })
    expect(location.hash).toBe("#/runs/r9")
  })

  it("offers attempts only on Nodes the engine retries", () => {
    open()

    expect([...host.querySelectorAll<HTMLOptionElement>('select[aria-label="Attempts Node"] option')].map(o => o.value)).toEqual(["build", "review"])
  })

  it("drops a key that would reach Object.prototype, and sends the rest", async () => {
    open()
    const keys = () => [...host.querySelectorAll<HTMLInputElement>('input[aria-label="Key"]')]
    await type(keys()[0]!, "__proto__.polluted")
    await type(field("Value of __proto__.polluted"), "yes")
    await type(field("Value of repo"), "acme/widgets")
    await act(async () => host.querySelector<HTMLButtonElement>('dialog button[type="submit"]')!.click())

    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(api.start).toHaveBeenCalledWith("ticket", { trigger: { repo: "acme/widgets" } })
  })

  it("posts no limits when none are given", async () => {
    open()
    await act(async () => host.querySelector<HTMLButtonElement>('dialog button[type="submit"]')!.click())

    expect(api.start).toHaveBeenCalledWith("ticket", { trigger: {} })
  })

  it("shows a refusal from the server in its own words", async () => {
    api.start.mockResolvedValue({ ok: false, error: "ticket works on this checkout's own repo" })
    open()
    await act(async () => host.querySelector<HTMLButtonElement>('dialog button[type="submit"]')!.click())

    expect(host.querySelector('[role="alert"]')?.textContent).toBe("ticket works on this checkout's own repo")
    expect(location.hash).toBe("")
  })
})

describe("StartRunButton's Flow hints", () => {
  it("says Flow: none, never a bare $, when the Flow and its Node set no budget", () => {
    const bare = { ...flow, policy: undefined, nodes: flow.nodes.map(n => ({ ...n, budgetUsd: undefined })) } as unknown as Flow
    act(() => root.render(<StartRunButton flow={bare} />))
    act(() => button("Start Run").click())
    const text = host.textContent ?? ""

    expect(text).not.toContain("Flow: $")
    expect(text.match(/Flow: none/g)).toHaveLength(2)
    expect(field("Run budget").placeholder).toBe("none")
    expect(field("Node budget").placeholder).toBe("none")
  })

  it("names the Flow's budgets when it sets them", () => {
    open()

    expect(host.textContent).toContain("Flow: $13")
    expect(host.textContent).toContain("Flow: $2")
  })
})

describe("StartRunButton's typed trigger fields", () => {
  const typed = { ...flow, nodes: [{ id: "start", type: "trigger", label: "Ticket ready", source: "adapter", adapter: "tracker", event: "issue.queue" }, ...flow.nodes.slice(1)] } as unknown as Flow
  const outputs = { tracker: { ops: {}, triggers: { "issue.queue": { type: "object", properties: {
    issue: { type: "object", properties: { key: { type: "string" }, points: { type: "integer" }, urgent: { type: "boolean" }, labels: { type: "array" } } },
  } } } } } as never
  const show = () => {
    act(() => root.render(<StartRunButton flow={typed} outputs={outputs} />))
    act(() => button("Start Run").click())
  }
  const submit = () => act(async () => host.querySelector<HTMLButtonElement>('dialog button[type="submit"]')!.click())

  it("sends each field as the type its schema declares, as an Adapter would", async () => {
    show()
    await type(field("Value of issue.key"), "PROJ-12")
    await type(field("Value of issue.points"), "3")
    await type(field("Value of issue.urgent"), "true")
    await type(field("Value of issue.labels"), '["ui", "retry"]')
    await submit()

    expect(api.start).toHaveBeenCalledWith("ticket", { trigger: { issue: { key: "PROJ-12", points: 3, urgent: true, labels: ["ui", "retry"] } } })
  })

  it("says which value doesn't fit its type, and starts nothing", async () => {
    show()
    await type(field("Value of issue.points"), "three")
    await type(field("Value of issue.urgent"), "yes")

    expect(host.textContent).toContain("issue.points takes a whole number")
    expect(host.textContent).toContain("issue.urgent takes true or false")
    expect(host.querySelector<HTMLButtonElement>('dialog button[type="submit"]')!.disabled).toBe(true)
    await submit()
    expect(api.start).not.toHaveBeenCalled()
  })
})

describe("Start Run with declared inputs", () => {
  const declared = {
    ...flow,
    nodes: [
      { id: "start", type: "trigger", label: "Ticket ready", source: "manual", inputs: [
        { key: "number", type: "number", required: true, description: "The PR" },
        { key: "dryRun", type: "boolean", required: false, default: "true" },
        { key: "note", type: "string", required: false, default: "hi" },
        { key: "force", type: "boolean", required: true },
      ] },
      ...flow.nodes.slice(1),
    ],
  } as unknown as Flow
  const submit = () => host.querySelector<HTMLButtonElement>('dialog button[type="submit"]')!

  it("asks for declared inputs first, typed and with defaults, then the keys the Flow reads", () => {
    act(() => root.render(<StartRunButton flow={declared} />))
    act(() => button("Start Run").click())

    expect([...host.querySelectorAll<HTMLInputElement>('input[aria-label="Key"]')].map(i => i.value)).toEqual(["number", "dryRun", "note", "force", "issue.key", "issue.title", "repo"])
    expect(field("Value of number").type).toBe("number")
    expect(field("Value of dryRun").type).toBe("checkbox")
    expect(field("Value of dryRun").checked).toBe(true)
    expect(field("Value of note").value).toBe("hi")
    expect(host.querySelector('[aria-label="number is required"]')).not.toBeNull()
  })

  it("won't start until every required input has a value", async () => {
    act(() => root.render(<StartRunButton flow={declared} />))
    act(() => button("Start Run").click())
    expect(submit().disabled).toBe(true)

    await type(field("Value of number"), "7")
    expect(submit().disabled).toBe(false)
    await act(async () => submit().click())
    // A required boolean with no default starts off, which already gives it false.
    expect(api.start).toHaveBeenCalledWith("ticket", { trigger: { number: 7, dryRun: true, note: "hi", force: false } })
  })
})

describe("Start Run's declared inputs and the other fields", () => {
  const withInputs = (inputs: unknown[]) => ({ ...flow, nodes: [{ id: "start", type: "trigger", label: "Ticket ready", source: "manual", inputs }, ...flow.nodes.slice(1)] }) as unknown as Flow
  const submit = () => host.querySelector<HTMLButtonElement>('dialog button[type="submit"]')!
  const keys = () => [...host.querySelectorAll<HTMLInputElement>('input[aria-label="Key"]')]

  it("still asks for issue.key when issue is declared as a string", async () => {
    act(() => root.render(<StartRunButton flow={withInputs([{ key: "issue", type: "string", required: false }])} />))
    act(() => button("Start Run").click())
    expect(keys().map(i => i.value)).toContain("issue.key")
  })

  it("won't start when another field writes over a declared input", async () => {
    act(() => root.render(<StartRunButton flow={withInputs([{ key: "number", type: "number", required: true }])} />))
    act(() => button("Start Run").click())
    await type(field("Value of number"), "42")
    expect(submit().disabled).toBe(false)

    act(() => button("Add field").click())
    await type(keys().at(-1)!, "number.x")
    await type(field("Value of number.x"), "abc")
    expect(submit().disabled).toBe(true)
    expect(host.textContent).toContain("number.x writes over input number")

    await type(keys().at(-1)!, "number")
    expect(submit().disabled).toBe(true)
    expect(host.textContent).toContain("number is given twice")
  })

  it("keeps an optional input's type when its key is renamed and changed back", async () => {
    act(() => root.render(<StartRunButton flow={withInputs([{ key: "count", type: "number", required: false }])} />))
    act(() => button("Start Run").click())
    await type(keys()[0]!, "counts")
    await type(field("Value of counts"), "abc")
    expect(submit().disabled).toBe(false)

    await type(keys()[0]!, " count ")
    expect(submit().disabled).toBe(true)
    expect(host.textContent).toContain("count takes a number")
  })

  it("gives a removed input its type again when its key is added back", async () => {
    act(() => root.render(<StartRunButton flow={withInputs([{ key: "count", type: "number", required: false }, { key: "dryRun", type: "boolean", required: false }])} />))
    act(() => button("Start Run").click())
    for (const [key, value] of [["count", "3"], ["dryRun", undefined]] as const) {
      act(() => host.querySelector<HTMLButtonElement>(`[aria-label="Remove ${key}"]`)!.click())
      act(() => button("Add field").click())
      await type(keys().at(-1)!, key)
      if (value) await type(field(`Value of ${key}`), value)
    }
    expect(field("Value of dryRun").type).toBe("checkbox")

    await act(async () => submit().click())
    expect(api.start).toHaveBeenCalledWith("ticket", { trigger: { count: 3, dryRun: false } })
  })

  it("lets a second row for a required input be removed", async () => {
    act(() => root.render(<StartRunButton flow={withInputs([{ key: "number", type: "number", required: true }])} />))
    act(() => button("Start Run").click())
    act(() => button("Add field").click())
    await type(keys().at(-1)!, "number")

    expect(keys().at(-1)!.readOnly).toBe(false)
    expect(host.querySelector('[aria-label="Remove number"]')).not.toBeNull()
  })
})

describe("a Subflow's Test run", () => {
  const subflow = {
    ...flow, kind: "subflow", outputs: [], workspace: { type: "shared" },
    nodes: [{ id: "inputs", type: "trigger", label: "Inputs", source: "manual", inputs: [{ key: "pr", type: "number", required: true }] }],
  } as unknown as Flow

  it("reads Test run and opens the form from its inputs", () => {
    act(() => root.render(<StartRunButton flow={subflow} />))
    expect(button("Start Run")).toBeUndefined()
    act(() => button("Test run").click())
    expect(host.querySelector("dialog")).not.toBeNull()
    expect(host.querySelector("dialog h3")!.textContent).toBe("Test run of ticket")
    expect(field("Value of pr")).not.toBeNull()
  })

  it("is disabled, saying why, on workspace: inherit", () => {
    act(() => root.render(<StartRunButton flow={{ ...subflow, workspace: { type: "inherit" } } as Flow} />))
    expect(button("Test run").disabled).toBe(true)
    expect(button("Test run").parentElement!.title).toContain("workspace: inherit")
  })
})
