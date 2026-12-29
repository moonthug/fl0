import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { ignoreLocalFiles } from "../config/gitignore.ts"
import { machineText } from "../config/machine.ts"
import { moveDb } from "../move-db.ts"
import { editDotenv, renderYaml, type InitPlan } from "./plan.ts"

// Writes a plan, and brings over the old database (ADR 0015): each file whole, to a temp file beside it and renamed into place, so a stop part-way never leaves half a file.
export function applyPlan(plan: InitPlan): void {
  const { folder } = plan
  mkdirSync(join(folder, ".fl0/flows"), { recursive: true })
  ignoreLocalFiles(folder)

  if (!plan.yamlExists || plan.yamlChanged) writeWhole(join(folder, "fl0.yaml"), renderYaml(plan))

  const envFile = join(folder, ".fl0/.env")
  const env = existsSync(envFile) ? readFileSync(envFile, "utf8") : ""
  if (!existsSync(envFile) || Object.keys(plan.env).length || plan.envRemove.length) writeWhole(envFile, editDotenv(env, plan.env, plan.envRemove), 0o600)
  // An existing .env may be readable by others; it holds secrets.
  chmodSync(envFile, 0o600)

  if (plan.machineApp) {
    mkdirSync(dirname(plan.machineApp.file), { recursive: true })
    writeWhole(plan.machineApp.file, machineText(plan.machineApp.app), 0o600)
  }
  if (plan.gitignore !== undefined) writeWhole(join(folder, ".gitignore"), plan.gitignore)
  if (plan.smokeFlow) {
    mkdirSync(dirname(plan.smokeFlow.to), { recursive: true })
    copyWhole(plan.smokeFlow.from, plan.smokeFlow.to)
  }
  // Last, as it can be refused while the old database is still in use, and every file is written by then.
  if (plan.copyDb) moveDb({ ...plan.copyDb, folder })
}

function writeWhole(file: string, text: string, mode?: number): void {
  const temp = tempFor(file)
  try {
    writeFileSync(temp, text, mode === undefined ? undefined : { mode })
    if (mode !== undefined) chmodSync(temp, mode)
    renameSync(temp, file)
  } finally {
    rmSync(temp, { force: true })
  }
}

function copyWhole(from: string, to: string): void {
  const temp = tempFor(to)
  try {
    copyFileSync(from, temp)
    renameSync(temp, to)
  } finally {
    rmSync(temp, { force: true })
  }
}

const tempFor = (file: string) => join(dirname(file), `.${basename(file)}.${process.pid}.tmp`)
