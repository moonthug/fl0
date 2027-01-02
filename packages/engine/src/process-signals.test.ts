import { spawn } from "node:child_process"
import { PROCESS_RULE } from "./workspaces/note.ts"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { HookInput } from "@anthropic-ai/claude-agent-sdk"
import { describe, expect, it } from "vitest"
import { checkSignals, fl0Pids, processCwd, signalsHook } from "./process-signals.ts"

const root = "/home/me/fl0"
const workspace = `${root}/.fl0/worktrees/run-1`
const cwds: Record<number, string> = { 4242: `${workspace}/apps/server`, 4243: workspace, 100: root }
const lookup = (pid: number) => cwds[pid]
// The worktree holds its own fl0.yaml, so a fl0 down inside it acts on the Run's own fl0.
const configOf = (dir: string) => (dir === workspace || dir.startsWith(`${workspace}/`) ? workspace : root)
const check = (command: string) => checkSignals(command, workspace, { cwdOf: lookup, parentOf: () => undefined, fl0Pids: () => [], configFolder: configOf })

describe("checkSignals", () => {
  it.each([
    ["pkill -f server.ts"],
    [`pkill -TERM -f "tsx.*src/server.ts"`],
    ["killall node"],
    ["cd x && killall node"],
    ["sudo pkill node"],
    ["/usr/bin/pkill node"],
    ["kill $(pgrep -f vite)"],
    ["kill `pgrep node`"],
    ["pgrep node | xargs kill"],
    ["pgrep node | xargs -r kill -9"],
    ["kill -9 -1"],
    ["kill -- -123"],
    ["kill 0"],
    ["cd .. && fl0 down"],
    ["cd ../.. && pnpm fl0 stop run-1"],
    ["fl0 down --dir /home/me/fl0"],
    ["if pgrep -f server.ts; then pkill -f server.ts; fi"],
    ["if true; then :; else killall node; fi"],
    ["for i in 1 2; do killall node; done"],
    ["while true; do pkill node; done"],
    ["for p in $(pgrep node); do kill $p; done"],
    ["bash -c 'pkill -f server.ts'"],
    [`sh -c "killall node"`],
    ["/bin/zsh -lc 'cd .. && fl0 down'"],
    ["eval 'killall node'"],
    ["timeout 5 pkill -f server.ts"],
    ["timeout -s KILL 5s killall node"],
    ["nice -n 10 pkill node"],
    ["sudo -s pkill node"],
    [`echo "don't $(pkill -f server.ts)"`],
    [`echo "it's up" && X=$(pgrep -f 'vite' | xargs kill)`],
    ["echo \"it's `killall node`\""],
    ["pnpm exec pkill -f server.ts"],
    ["pnpm dlx kill-port 3001"],
    ["npx kill-port 3001"],
    ["npx -y fkill-cli node"],
    ["yarn exec killall node"],
    ["bunx kill-port 3001"],
    ["kill-port 3001"],
    ["fkill node"],
    ["find . -name '*.pid' -exec pkill node \\;"],
    ["find . -execdir killall node {} +"],
    [`pid=$PPID; kill "$pid"`],
    ["PID=$(pgrep node); kill $PID"],
    ["PID=$(lsof -ti:3000); kill -9 $PID"],
    ["kill $(lsof -t -i:3000)"],
    ["kill $(ps aux | grep vite | awk '{print $2}')"],
    ["pgrep node | while read p; do kill $p; done"],
    ["PID=$(pgrep node); trap 'kill $PID' EXIT"],
    ["PID=$!; PID=$PPID; kill $PID"],
    ["sleep 30 & PID=$!; export PID=$PPID; kill \"$PID\""],
    ["sleep 30 & PID=$!; for PID in $(pgrep node); do kill $PID; done"],
    ["# don't leave the server running\npkill -f server.ts"],
    ["echo hi # it's done\nkillall node"],
    ["# feed it <<EOF\npkill -f server.ts\nEOF"],
    ["kill -9 -- -123"],
    ["kill -TERM -- -123"],
    ["kill 2>/dev/null -- -123"],
    ["for name in node; do /usr/bin/env killall node; done"],
    ["/usr/bin/sudo pkill node"],
    ["pkill node 2>&1"],
    ["diff <(pkill node) b"],
    ["case $x in a) pkill node;; esac"],
    ["case $x in\n  a|b) killall node ;;\nesac"],
    ["foo() { pkill node; }; foo"],
    ["foo () { pkill node; }"],
    ["function f { killall node; }"],
    ["function f() { killall node; }"],
    ["trap 'pkill -f server.ts' EXIT"],
    ["trap -- \"killall node\" INT TERM"],
    ["pgrep -f server | xargs sh -c 'kill \"$@\"' _"],
    ["pgrep -f server | xargs -n1 bash -c 'kill $0'"],
    ["coproc pkill node"],
    ["pkill\\\n -f server.ts"],
    ["pk\\\nill -f server.ts"],
    ["fuser -k 3000/tcp"],
    ["node s.js & PID=$!; trap 'pkill x' EXIT"],
    ["fl0 --dir /tmp down"],
    ["fl0 -C /tmp stop"],
    ["fl0 --dir=/tmp down"],
    ["fuser -k -TERM 3000/tcp"],
    ["fuser -vk 3000/tcp"],
    ["sudo fuser -n tcp -k 3000"],
    ["cd ~ && fl0 down"],
    ["cd ~/MyWorkspace/fl0 && fl0 stop run-1"],
    ["cd $HOME/fl0 && fl0 down"],
    ["cd ../* && fl0 down"],
    ["(cd /tmp; fl0 down)"],
    ["{ cd /tmp; fl0 down; }"],
    ["(cd .. && fl0 down)"],
    ["pushd /tmp && fl0 down"],
    ["pushd .. > /dev/null; fl0 stop run-1"],
    ["2>/dev/null pkill -f server.ts"],
    [">/dev/null pkill -f server.ts"],
    ["pnpm --filter @fl0/server exec pkill -f server.ts"],
    ["pnpm -C apps/server exec killall node"],
    ["npm --prefix apps/server exec kill-port 3001"],
    ["cat <<EOF\n$(pkill -f server.ts)\nEOF"],
    ["cat <<'EOF'\nnotes\nEOF\npkill -f server.ts"],
    ["> /tmp/out killall node"],
    [`cd .. && echo "$(fl0 down)"`],
    [`echo "$(pkill -f server.ts)"`],
    ["echo `killall node`"],
    ["x=$(echo $(killall node))"],
    ["cd /home/me/fl0 && bash -c 'fl0 down'"],
    ["cd /home/me/fl0 && eval 'fl0 stop run-1'"],
    ["sudo -u me killall node"],
  ])("refuses %s, naming the rule", command => {
    const verdict = check(command)

    expect(verdict).toMatchObject({ allowed: false })
    expect(verdict.allowed || verdict.reason).toMatch(/Stop only processes you started/)
  })

  it.each([
    ["kill 4242"],
    ["kill -TERM 4242 4243"],
    ["kill -s KILL 4242"],
    ["kill 4242 2>/dev/null"],
    ["kill 4242 2>&1"],
    ["kill 4242 >/dev/null 2>&1 || true"],
    ["kill 4242 > /dev/null"],
    ["kill -TERM -- 4242"],
    ["kill -s TERM -- 4242"],
    ["kill -9 -- 4242"],
    ["kill -- 4242"],
    ["sleep 30 & kill $!"],
    ["kill $(cat server.pid)"],
    ["kill $SERVER_PID; sleep 1; pgrep -f server.ts || echo stopped"],
    ["ps -p 4242 && kill 4242"],
    ["grep -r pkill docs"],
    [`rg "killall node" README.md`],
    ["kill -l"],
    ["fl0 down"],
    ["cd apps/server && fl0 stop run-1"],
    ["pnpm typecheck && pnpm test"],
    ["if test -f x; then kill 4242; fi"],
    ["bash -c 'kill 4242'"],
    ["timeout 60 pnpm test"],
    ["(cd apps/server && fl0 down)"],
    ["pushd apps/server && fl0 stop run-1 && popd"],
    ["2>/dev/null ls"],
    ["command -v pkill"],
    ["sleep 30 & PID=$!; kill $PID"],
    ["sleep 30 & export PID=$!; echo $PID; kill $PID"],
    ["pnpm dev & PID=$!; sleep 2; kill $PID 2>/dev/null"],
    ["sleep 30 & kill $! >/dev/null 2>&1 || true"],
    ["sleep 30 & kill $! &>/dev/null"],
    ["trap 'kill $!' EXIT"],
    ["case $x in a) echo pkill;; esac"],
    ["sleep 30 &\nPID=$!\nkill $PID"],
    ["kill \\\n  4242"],
    ["fuser -v 3000/tcp"],
    ["node s.js & PID=$!; trap 'kill $PID' EXIT"],
    ["node s.js & PID=$!; trap \"kill $PID\" EXIT"],
    ["sleep 30 & pid=\"$!\"; kill $pid"],
    ["(sleep 30 & pid=$!; kill $pid)"],
    ["sleep 30 & PID=$! # don't forget it\nkill $PID"],
    [`sleep 30 & PID="$!"; sleep 1; kill "$PID"`],
    ["sleep 30 & SERVER=$!\ncurl -s localhost:3001 || true\nkill -TERM ${SERVER}"],
    ["command -V killall && echo found"],
    ["if command -v fl0; then echo yes; fi"],
    ["pnpm --filter @fl0/server exec tsc"],
    ["cat > notes.md <<'EOF'\npkill is refused\nkillall too\nEOF"],
    ["cat > notes.md <<-EOF\n\tkill by pattern is refused\n\tEOF"],
    [`git commit -m "$(cat <<'EOF'\nkill by pattern is refused\nfl0 down outside is refused\nEOF\n)"`],
    ["cat <<< 'pkill is a word'"],
    [`echo "don't stop" && pnpm exec tsc`],
    ["npx vitest run"],
    ["find . -name '*.ts' -exec grep -l pkill {} +"],
  ])("allows %s", command => {
    expect(check(command)).toEqual({ allowed: true })
  })

  it("checks only what the command's text shows when asked after the fact, as a process already stopped has no folder to read", () => {
    const gone = { cwdOf: () => undefined, parentOf: () => undefined, fl0Pids: () => [] }

    expect(checkSignals("kill 4242", workspace, gone, { live: false })).toEqual({ allowed: true })
    expect(checkSignals("kill -TERM 4242 4243", workspace, gone, { live: false })).toEqual({ allowed: true })
    expect(checkSignals("kill 4242 2>/dev/null", workspace, gone, { live: false })).toEqual({ allowed: true })
    expect(checkSignals("pkill -f server.ts", workspace, gone, { live: false })).toMatchObject({ allowed: false })
    expect(checkSignals("kill -9 -1", workspace, gone, { live: false })).toMatchObject({ allowed: false })
    expect(checkSignals("cd .. && fl0 down", workspace, gone, { live: false })).toMatchObject({ allowed: false })
  })

  it("refuses fl0 down where it would stop a running fl0 this Run didn't start, as in a person's own checkout", () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-shared-"))
    mkdirSync(join(dir, ".fl0"), { recursive: true })
    writeFileSync(join(dir, "fl0.yaml"), "flows: flows\n")
    const host = { cwdOf: () => undefined, parentOf: () => undefined, fl0Pids: () => [] }

    writeFileSync(join(dir, ".fl0/server.json"), JSON.stringify({ pids: [process.ppid] }))
    expect(checkSignals("fl0 down", dir, host, { shared: true })).toMatchObject({ allowed: false, reason: expect.stringMatching(/fl0 up or fl0 watch/) })
    expect(checkSignals("pnpm fl0 stop run-1", dir, host, { shared: true })).toMatchObject({ allowed: false })
    rmSync(join(dir, ".fl0/server.json"))
    writeFileSync(join(dir, ".fl0/watch.pid"), `${process.ppid}\n`)
    expect(checkSignals("fl0 down", dir, host, { shared: true })).toMatchObject({ allowed: false })
    // A fl0 up the agent started itself, below the fl0 running it, it may stop; a record naming gone processes stops nothing.
    writeFileSync(join(dir, ".fl0/watch.pid"), "4242\n")
    expect(checkSignals("fl0 down", dir, { ...host, parentOf: pid => (pid === 4242 ? process.pid : undefined) }, { shared: true })).toEqual({ allowed: true })
    writeFileSync(join(dir, ".fl0/watch.pid"), "999999\n")
    expect(checkSignals("fl0 down", dir, host, { shared: true })).toEqual({ allowed: true })
    rmSync(dir, { recursive: true, force: true })
  })

  it("lets an agent stop the fl0 up it started in the Run's own worktree, and not the one above it", () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-own-"))
    const tree = join(dir, ".fl0/worktrees/run-1")
    mkdirSync(join(tree, ".fl0"), { recursive: true })
    writeFileSync(join(tree, "fl0.yaml"), "flows: flows\n")
    // fl0 up starts its processes detached, so their parent is 1, not the agent.
    writeFileSync(join(tree, ".fl0/server.json"), JSON.stringify({ pids: [process.ppid, 700] }))
    writeFileSync(join(dir, ".fl0/server.json"), JSON.stringify({ pids: [800] }))
    const host = { cwdOf: () => tree, parentOf: () => 1 }

    expect(checkSignals("kill 700", tree, host)).toEqual({ allowed: true })
    expect(checkSignals("fl0 down", tree, host)).toEqual({ allowed: true })
    expect(checkSignals("kill 800", tree, host)).toMatchObject({ allowed: false, reason: expect.stringMatching(/started by fl0 up or fl0 watch/) })
    expect(checkSignals("kill 700", tree, host, { shared: true })).toMatchObject({ allowed: false })
    expect(checkSignals("fl0 down", tree, host, { shared: true })).toMatchObject({ allowed: false })
    rmSync(dir, { recursive: true, force: true })
  })

  it("refuses kill 123) with the reason for the pid, not as a pattern", () => {
    expect(check("(kill 100)")).toMatchObject({ allowed: false, reason: expect.stringContaining("pid 100") })
  })

  it("refuses fl0 down in a worktree without its own fl0.yaml, where it would stop the checkout's fl0", () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-down-"))
    const tree = join(dir, ".fl0/worktrees/run-1")
    mkdirSync(join(tree, "apps"), { recursive: true })
    writeFileSync(join(dir, ".fl0/.env"), "X=1\n")
    const host = { cwdOf: () => undefined, parentOf: () => undefined, fl0Pids: () => [] }

    expect(checkSignals("fl0 down", tree, host)).toMatchObject({ allowed: false, reason: expect.stringMatching(/fl0 down/) })
    expect(checkSignals("cd apps && fl0 stop run-1", tree, host)).toMatchObject({ allowed: false })
    writeFileSync(join(tree, "fl0.yaml"), "flows: flows\n")
    expect(checkSignals("fl0 down", tree, host)).toEqual({ allowed: true })
    expect(checkSignals("cd apps && fl0 stop run-1", tree, host)).toEqual({ allowed: true })
    rmSync(dir, { recursive: true, force: true })
  })

  it("doesn't refuse a variable it can't resolve when asked after the fact, as the sandbox has already refused a signal outside", () => {
    const gone = { cwdOf: () => undefined, parentOf: () => undefined, fl0Pids: () => [] }

    expect(checkSignals("kill $PID", workspace, gone, { live: false })).toEqual({ allowed: true })
  })

  it("refuses a pid whose folder is outside the workspace, such as the checkout's own fl0 up", () => {
    expect(check("kill 100")).toMatchObject({ allowed: false, reason: expect.stringContaining("100") })
  })

  it("refuses a pid whose folder it can't tell", () => {
    expect(check("kill 4242 999")).toMatchObject({ allowed: false, reason: expect.stringContaining("999") })
  })

  it("refuses the pid of the fl0 running the agent, wherever it runs", () => {
    expect(checkSignals(`kill ${process.pid}`, workspace, { cwdOf: () => workspace, fl0Pids: () => [] })).toMatchObject({ allowed: false })
  })

  describe("in a person's own checkout, where fl0 up and fl0 watch run from the workspace itself", () => {
    const checkout = root
    // 500 and 501 are fl0 up's processes, 502 fl0 watch; 510 is fl0 up's server under 500; 600 is this Run's scratch server, under fl0 itself.
    const parents: Record<number, number> = { 510: 500, 600: process.pid, [process.pid]: 500 }
    const host = { cwdOf: () => checkout, parentOf: (pid: number) => parents[pid], fl0Pids: () => [500, 501, 502] }
    const shared = (command: string) => checkSignals(command, checkout, host, { shared: true })

    it.each([["kill 500"], ["kill 502"], ["kill -9 510"]])("refuses %s, a process of the person's own fl0", command => {
      expect(shared(command)).toMatchObject({ allowed: false, reason: expect.stringMatching(/started by fl0 up or fl0 watch/) })
    })

    it("still lets an agent stop a process it started, below the fl0 running it", () => {
      expect(shared("kill 600")).toEqual({ allowed: true })
    })
  })

  it("reads the processes of fl0 up and fl0 watch from the .fl0 folder of the workspace or any folder above it", () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-pids-"))
    mkdirSync(join(dir, ".fl0/worktrees/run-1"), { recursive: true })
    writeFileSync(join(dir, ".fl0/server.json"), JSON.stringify({ url: "u", pids: [11, 12] }))
    writeFileSync(join(dir, ".fl0/watch.pid"), "13\n")

    expect(fl0Pids(join(dir, ".fl0/worktrees/run-1")).sort()).toEqual([11, 12, 13])
    expect(fl0Pids(dir).sort()).toEqual([11, 12, 13])
    rmSync(dir, { recursive: true, force: true })
  })

  it("lets an agent stop a real process it started in its workspace, and no other", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-signals-"))
    const sleeper = spawn("sleep", ["30"], { cwd: dir, stdio: "ignore" })
    try {
      await new Promise(resolve => sleeper.once("spawn", resolve))

      expect(processCwd(sleeper.pid!)).toBeDefined()
      expect(checkSignals(`kill ${sleeper.pid}`, dir)).toEqual({ allowed: true })
      expect(checkSignals(`kill ${sleeper.pid}`, join(dir, "elsewhere"))).toMatchObject({ allowed: false })
    } finally {
      sleeper.kill()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("signalsHook", () => {
  const run = (tool_name: string, command: string) =>
    signalsHook(workspace, { cwdOf: lookup, parentOf: () => undefined, fl0Pids: () => [] }).hooks[0]!(
      { hook_event_name: "PreToolUse", tool_name, tool_input: { command } } as unknown as HookInput,
      undefined,
      { signal: new AbortController().signal },
    )

  it("denies a Bash command that kills by pattern, with the reason, whatever the Flow's guard policy says", async () => {
    expect(await run("Bash", "pkill -f server.ts")).toMatchObject({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: expect.stringMatching(/by name or pattern/) },
    })
  })

  it("lets other commands and tools through", async () => {
    expect(await run("Bash", "kill 4242")).toEqual({})
    expect(await run("Grep", "pkill")).toEqual({})
  })
})

describe("PROCESS_RULE", () => {
  it("tells the agent never to stop processes by port, as fuser -k does", () => {
    expect(PROCESS_RULE).toMatch(/by name, pattern or port/)
  })
})
