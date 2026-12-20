import { resolve } from "node:path"
import { SkillLibrary } from "@fl0/engine"
import { adapters } from "../adapters.ts"
import { startedIn } from "../config/load.ts"
import { outputCatalog } from "../catalog.ts"
import { FlowFolder } from "../flows.ts"
import { flowsDir, libraryDir, workRepo } from "../paths.ts"

// Where the user ran fl0, so file arguments resolve as they typed them.
export const cwd = startedIn
export const library = new SkillLibrary(libraryDir)
export const folder = new FlowFolder(flowsDir, () => library.names(workRepo), adapters, outputCatalog(adapters))

// The named Flow files, or every Flow in the folder when none is named.
export async function flowEntries(files: string[]) {
  return files.length ? await Promise.all(files.map(f => folder.load(resolve(cwd, f)))) : await folder.list()
}
