import { fl0Home, workRepo } from "../../paths.ts"
import { Releases, toolPaths } from "../../releases.ts"
import { exits, type CliCommand } from "../command.ts"

// fl0 release <tag>: tags HEAD of the fl0 repo if needed, installs that tag in its own checkout, and pins it.
async function release(tag?: string): Promise<number> {
  let releases: Releases
  try {
    releases = new Releases({ home: fl0Home, repo: workRepo, ...toolPaths() })
  } catch (err) {
    console.log((err as Error).message)

    return 1
  }
  if (!tag) {
    console.log(releases.pinned() ? `pinned: ${releases.pinned()}` : "no release pinned yet")

    return 0
  }

  console.log(`installing fl0 ${tag} from ${workRepo}; this runs pnpm install, typecheck and test in the release`)
  let result: { tagged: boolean; dir: string }
  try {
    result = releases.release(tag)
  } catch (err) {
    console.log((err as Error).message)

    return 1
  }
  const { tagged, dir } = result
  console.log(`${tagged ? "tagged" : "found tag"} ${tag} (local only, not pushed)`)
  console.log(`pinned ${tag} in ${dir}`)
  console.log(`the launcher runs pnpm ${releases.pnpm} with node ${releases.node}`)
  console.log(`run flows with: ${releases.launcher} run <flow> [key=value ...]`)

  return 0
}

export const releaseCommand: CliCommand = {
  name: "release",
  similar: ["pin", "install", "tag"],
  register: program => program.command("release")
    .description("install and pin a release, or show the pinned one")
    .argument("[tag]", "the version to tag, install and pin, such as v1.2.0")
    .action(exits(release)),
}
