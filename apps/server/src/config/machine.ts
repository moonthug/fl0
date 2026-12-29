import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { parseDocument, stringify } from "yaml"
import { z } from "zod"
import { ConfigError } from "./errors.ts"

// What every folder's fl0 on this machine shares, in ~/.fl0 (ADR 0030).
export const MACHINE_FILE = "machine.yaml"

export const APP_ID = "FL0_GITHUB_APP_ID"
export const APP_KEY = "FL0_GITHUB_APP_KEY"

// The GitHub App fl0 acts as: its id, and the path of its private key, never the key itself.
export type MachineApp = { id: string; keyFile: string }

const appSchema = z.strictObject({ id: z.union([z.string(), z.number()]).transform(String), keyFile: z.string().min(1) })
const machineSchema = z.strictObject({ github: z.strictObject({ app: appSchema }).optional() })

export function readMachineApp(fl0Home: string): MachineApp | undefined {
  const file = join(fl0Home, MACHINE_FILE)
  if (!existsSync(file)) return undefined

  const doc = parseDocument(readFileSync(file, "utf8"))
  const parsed = doc.errors.length ? undefined : machineSchema.safeParse(doc.toJS() ?? {})
  if (!parsed?.success) throw new ConfigError(`${file}: expected github.app with an id and a keyFile; fix it, or delete it and run fl0 init again`)

  return parsed.data.github?.app
}

export const machineText = (app: MachineApp): string => `# The GitHub App every folder's fl0 on this machine acts as; fl0 init writes it.\n${stringify({ github: { app } })}`
