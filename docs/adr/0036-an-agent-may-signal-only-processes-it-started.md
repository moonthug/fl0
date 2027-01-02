# An agent may signal only processes it started

An agent Node runs commands as the same user, on the same machine, as the fl0 running it. On 18 Dec a build agent stopped its scratch server with `pkill -TERM -f "tsx.*src/server.ts"` and killed the person's own `fl0 up` with it (FL0-158). Claude and Codex run commands differently, so no single check covers both.

## Decision

- **Every agent that can run commands is told the rule.** The engine adds it to the prompt of each Claude Node with `Bash` and of every ChatGPT Node, as Codex can run a command for any Node: stop only processes you started, by their pid; never by name or pattern; never `fl0 down` or `fl0 stop` outside your own folder. A Flow can't leave it out.
- **On Claude, a check on the command refuses it before it runs.** A PreToolUse hook (`signalsHook` in `packages/engine/src/process-signals.ts`) reads each Bash command. It refuses `pkill`, `killall`, `kill` of anything it can't name as a literal pid, a process group, a pid recorded by `fl0 up` or `fl0 watch` or below one, and a pid running outside the Run's workspace. It also refuses `fl0 down`/`fl0 stop` outside that workspace. It always runs, whatever the Flow's guard policy says.
- **On ChatGPT, Codex's OS sandbox refuses the signal.** Codex runs commands itself and reports each only once it has started, so fl0 can't refuse one in time. Before a ChatGPT Node with `Bash` starts, fl0 asks the sandbox on this machine (`codex sandbox … kill -0 <fl0's pid>`) whether a command inside can signal a process outside.
- **Where Codex's sandbox leaks signals, fl0 fails closed.** A ChatGPT Node with `Bash` fails with `agent:tool_denied` before Codex starts. macOS's seatbelt contains signals; whether Linux's sandbox does is found out on each machine, not assumed. The answer is kept for the life of the runner. A probe that gives no answer (an error, a timeout, a Codex whose `sandbox` command differs) also fails the Node, but with its own reason and Codex's stderr, and isn't kept, so the next Node asks again.
- **A ChatGPT Node without `Bash` still starts anywhere.** It may run only commands that read. The check on each event stops a Run whose reader runs anything else.
- **After the fact, the ChatGPT check reads only the command's text.** It stops a Run that tried a pattern kill, a process group or `fl0 down` outside. It doesn't ask where a pid runs: a process the agent stopped is gone by then.

## Considered Options

- **Run every agent where the host's processes can't be reached**, such as its own pid namespace or container (the sandboxing half of FL0-48). Rejected for now: it needs per-platform isolation that fl0 doesn't have. FL0-48 can still replace the Claude check with it.
- **Check Codex's commands as they are reported.** Rejected as the only guard: Codex has already started the command, so the person's fl0 can be dead before the Run is stopped.
- **Take `Bash` away from every ChatGPT Node.** Rejected: on macOS the sandbox already refuses the signal, and Nodes there would lose commands for nothing.

## Consequences

- A Flow can move a Node between Claude and ChatGPT without losing the protection. On a machine whose Codex sandbox leaks signals, a ChatGPT Node with `Bash` fails until it is moved to Claude.
- The Claude check reads text, so a determined agent can still get around it, for example with a script file or `node -e`. The rule in the prompt and the OS sandbox are the other two layers.
- A reader on a machine whose sandbox leaks signals is stopped after, not before, a command that isn't a read.
- `fl0 watch` records its pid in `.fl0/watch.pid` beside `fl0 up`'s `server.json`, so the check can protect both.
