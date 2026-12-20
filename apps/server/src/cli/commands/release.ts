import { fl0Home, workRepo } from "../../paths.ts"
import { Releases, toolPaths } from "../../releases.ts"
import { exits, type CliCommand } from "../command.ts"

// fl0 release [tag]: downloads a release CI built and checked, the newest unless one is named, and pins it.
async function release(tag?: string): Promise<number> {
  let releases: Releases
  try {
    releases = new Releases({ home: fl0Home, repo: workRepo, ...toolPaths() })
  } catch (err) {
    console.log((err as Error).message)

    return 1
  }

  const before = releases.pinned()
  console.log(`pinned now: ${before ?? "nothing"}`)
  console.log(`installing ${tag ?? "the newest release"}; this downloads CI's build and runs only pnpm install`)

  let result: Awaited<ReturnType<Releases["release"]>>
  try {
    result = await releases.release(tag)
  } catch (err) {
    console.log((err as Error).message)

    return 1
  }

  const { tag: installed, dir, downloaded } = result
  console.log(`${downloaded ? "downloaded" : "already installed"} ${installed}; pinned ${installed} in ${dir}`)
  console.log(`the launcher runs pnpm ${releases.pnpm} with node ${releases.node}`)
  console.log(`run flows with: ${releases.launcher} run <flow> [key=value ...]`)

  return 0
}

export const releaseCommand: CliCommand = {
  name: "release",
  similar: ["pin", "install", "upgrade", "update"],
  register: program => program.command("release")
    .description("download and pin a release CI built")
    .argument("[tag]", "the release to install and pin, such as v0.38; an installed one is only re-pinned")
    .action(exits(release)),
}
