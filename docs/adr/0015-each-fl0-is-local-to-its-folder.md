# Each fl0 is local to its folder

A folder's fl0 has kept its own `.fl0/` since `fl0 up` arrived, with two exceptions, both for the repo fl0 is built in. The release launcher sent `watch`, `run` and `runs` there to a shared database in `~/.fl0/fl0.db`. Since PR #86, `fl0 up` in that repo also used that database and the repo's `flows/`, so its canvas would show the watcher's Runs. So one folder had two meanings: the launcher's database, or the one `fl0 up` and the config loader picked, which were different files. The canvas could miss the Runs the watcher started, and nothing stopped one fl0 from opening another's data.

## Decision

- **Every fl0 is local to its folder.** Its database (`db` in `fl0.yaml`, default `.fl0/fl0.sqlite`), Flows (`flows`, default `.fl0/flows`) and worktrees (`worktrees`, default `.fl0/worktrees`) are the folder's, and every command resolves them through the config loader. That includes `fl0 up`, `watch`, `run`, `runs`, `stop` and `replay`, in every folder, the repo fl0 is built in included. The canvas and the watcher of one folder always open the same database, and never another folder's.
- **The launcher only finds the folder.** It finds the nearest folder up with a `fl0.yaml` (which then says the rest) or a `.fl0/server.json`, and hands it over. With neither, the folder is the git checkout you're in, or else the current folder. It sets no `FL0_DB`, `FL0_FLOWS` or `FL0_WORKTREES`. `~/.fl0` keeps releases, the pinned link and the launcher, and nothing a Run writes. `fl0 release` still works on the repo the launcher was written for.
- **`fl0 up` shares nothing.** The server it starts gets the folder and none of the caller's database, Flows or worktrees settings, so it resolves them from the folder's config as the watcher does. PR #86's sharing is undone.
- **A database knows whose it is.** A one-row `instance` table records the folder that owns it. The first opener that names its folder claims it. A second server or watcher for the same folder opens it as before, and leases share the work between them ([ADR 0006](0006-one-lease-per-waiting-run.md)). A database another folder owns is refused: "<db> belongs to the fl0 in <folder>; this one is <folder>".
- **Worktrees sit inside the folder, and the search stops at a git top.** Looking upward for `fl0.yaml` or `.fl0/.env` stops after a folder with a `.git`, in the config loader and in the launcher alike. An agent working in `<folder>/.fl0/worktrees/<run>` finds that worktree's own files, never the folder's database or tokens.
- **A pinned release's Flows come from the folder.** The release supplies the code and nothing else. Its watcher reads the folder's Flows, here `flows/`, so a Flow change is live once it is saved or pulled, with no new release.
- **Trigger memory lives in the folder's database**, in `trigger_seen`, next to the Runs it started.
- **Moving over is a one-off copy.** `fl0 move-db` copies a database into the folder's own: by default the old shared `~/.fl0/fl0.db`, or another one with `--from`. Past Runs, waiting questions and trigger memory come along. Then the folder claims the copy. It is refused while another process has the source open (`lsof`) or holds a live lease in it, and the message names the process or lease. If the destination already has Runs it is refused too, unless `--force` is given, which first sets the old file aside as `<name>.stale-<time>`. The source is left as it was. `fl0 init` writes a `fl0.yaml`, keeps `.fl0` out of git, and offers the move when an old database is there and the folder's own isn't. An old `.fl0/fl0.db` is never chosen as the default, since it can be a stale one left by an earlier `fl0 up`. The live one is moved in instead.

## Considered Options

- **Keep the shared database for the repo fl0 is built in.** This keeps the dogfood setup as it is, but one folder goes on meaning two places, and the canvas keeps missing Runs whenever the two disagree.
- **Keep worktrees in `~/.fl0/worktrees`.** This avoids nesting a worktree inside the folder, but `~/.fl0` then holds what a Run writes, shared by every folder. Stopping the search at a git top fixes the nesting at its cause.

## Consequences

- Changes ADR 0001: the pinned release no longer comes with a shared `~/.fl0` database, and dogfooding runs in the repo's own `.fl0/`.
- Before switching to a release cut after this change, stop the old watcher and server, then run `fl0 move-db` in the repo so its Runs come along. The first release after this change still writes the old launcher, because the old release's code writes it. A second `fl0 release` writes the new one.
